/**
 * The hook ingress (AD-6, AD-27): `POST /hook/v1/<Event>` from the shim, on the transport
 * `channel.ts` gives it. It checks the token before the body is read, parses the payload, keeps only the
 * `HookMeta` whitelist, answers 204 with no body (for `PermissionRequest` that means "no
 * decision"), and only after the response went out applies the hook signal. Every response
 * has an empty body, except a hub decision on a held `PermissionRequest` (AD-52): with
 * `onPermissionRequest` set, that hook is applied first and its connection is held until the
 * core decides (`200` with the decision) or releases it (`204`); nothing times it out. The raw body is never logged, stored or passed on; refusals log
 * `hook_rejected {status}` only.
 *
 * Statuses: 401 bad or missing token; 404 other path, method or event; 400 invalid JSON, not an
 * object, a path event that differs from `hook_event_name`, or no `session_id`; 413 above
 * 8 MiB; 204 accepted.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { type Clock, stampOf, systemClock } from "@agent-hub/platform/clock";
import type { Logger } from "@agent-hub/platform/log";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import type { HookSignal } from "../signals.ts";
import { HeldHooks, type Hold } from "./held.ts";
import {
  backgroundFieldsOf,
  fieldNamesOf,
  isHookEvent,
  parseHookMeta,
  type RecordedValue,
  redactPayload,
  shareFieldsOf,
  subagentFieldsOf,
  toolInputSha256Of,
} from "./meta.ts";

import type { HookRecorder } from "./record.ts";

export const HOOK_BODY_LIMIT = 8 * 1024 * 1024;

const HELLO_PATH = "/hook/v1/hello";
const NONCE = /^[A-Za-z0-9_-]{43}$/;

/**
 * What a `PermissionRequest` carries beyond the whitelist (AD-51): memory only, handed to the
 * core once and kept there only while the request is open.
 */
export interface PermissionContent {
  toolInput: Record<string, unknown>;
  /** `permission_suggestions` as Claude Code sent them; null when absent. */
  suggestions: unknown[] | null;
  toolInputSha256: string | null;
}

/** The core's verdict on a `PermissionRequest`: applied (admitted) and held, or answered 204. */
export interface PermissionVerdict {
  admitted: boolean;
  hold: boolean;
}

export interface HookIngressOptions {
  /** The token of `hook.token`; requests carry `Authorization: Bearer <token>`. */
  token: string;
  /**
   * Applies one hook signal, after its 204 was sent. Returns true when the hook was admitted
   * (its session is known or its `cwd` is under a registered root).
   */
  onHook: (signal: HookSignal) => boolean;
  /**
   * Holds `PermissionRequest` (E03 story 2): applies the signal itself and returns whether to
   * hold the connection. `holdId` is null when the limit `maxHeld` is reached (the verdict must
   * then release). Absent: every hook, `PermissionRequest` included, is answered 204 at once.
   */
  onPermissionRequest?: (
    signal: HookSignal,
    content: PermissionContent,
    hold: { holdId: string | null },
  ) => PermissionVerdict | Promise<PermissionVerdict>;
  /**
   * FB-24: true for the session id of a hub listing run (`ListingSessions`). Its hooks are
   * answered 204 like any other and then dropped: not applied, not counted, not recorded.
   */
  ignoreSession?: (sessionId: string) => boolean;
  /** The registry of held connections; the core keeps it to decide and release. */
  held?: HeldHooks;
  /** At most this many held at once (`attentionMaxHeld`); beyond it the verdict gets no hold id (the domain logs `hold_refused` when it would have held). */
  maxHeld?: number;
  /** A held client closed its connection before the core settled it. */
  onHeldClosed?: (holdId: string) => void;
  log: Logger;
  /** Dev core: logs `hook_received {hook, sessionId, receivedAt}` for each admitted hook. */
  dev?: boolean;
  /** Dev record mode: admitted payloads, redacted, are appended here. */
  recorder?: HookRecorder | null;
  clock?: Clock;
}

interface Pending {
  signal: HookSignal;
  /** Redacted payload for record mode; null when not recording. */
  payload: Record<string, RecordedValue> | null;
}

/** The proof the Node script expects: it binds the port the script connected to and its nonce. */
export function hookProof(token: string, port: number, nonce: string): string {
  return createHmac("sha256", token)
    .update(`agent-hub-hook/1\0server\0${port}\0${nonce}`)
    .digest("base64url");
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

/** `x-agent-hub-pid`: a positive decimal PID, else null (treated as "not alive"). */
export function parsePidHeader(value: string | string[] | undefined): number | null {
  if (typeof value !== "string" || !/^[1-9]\d{0,9}$/.test(value.trim())) return null;
  const pid = Number(value.trim());
  return pid <= 2_147_483_647 ? pid : null;
}

function parseBody(body: unknown): Record<string, unknown> | null {
  if (!Buffer.isBuffer(body) || body.length === 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body.toString("utf8"));
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  return parsed as Record<string, unknown>;
}

/** Builds the ingress (not listening): `inject` in tests, `startHookIngress` in the core. */
export function buildHookIngress(options: HookIngressOptions): FastifyInstance {
  const { log } = options;
  const clock = options.clock ?? systemClock;
  const expected = digest(`Bearer ${options.token}`);
  const pending = new WeakMap<FastifyRequest, Pending>();
  const held = options.held ?? new HeldHooks();
  const maxHeld = options.maxHeld ?? 200;

  const refuse = (reply: FastifyReply, status: number): FastifyReply => {
    log.info("hook_rejected", { status });
    return reply.code(status).send();
  };

  // Both sides are hashed to equal-length digests, so the comparison takes the same time
  // whatever the given header's length.
  const authorized = (given: string | undefined): boolean =>
    typeof given === "string" && timingSafeEqual(digest(given), expected);

  const app = Fastify({
    logger: false,
    bodyLimit: HOOK_BODY_LIMIT,
    // A held `PermissionRequest` outlives Node's 300 s default; the body arrives at once.
    requestTimeout: 0,
    // The router refuses a malformed escape or an over-long param before `onRequest` runs;
    // answer those like any other refusal: empty body, token first, else 404.
    frameworkErrors: (_error, request, reply) =>
      refuse(reply, authorized(request.headers.authorization) ? 404 : 401),
  });

  // Any content type: the body is read as bytes and parsed as JSON in the handler.
  app.removeAllContentTypeParsers();
  app.addContentTypeParser("*", { parseAs: "buffer" }, (_request, body, done) => {
    done(null, body);
  });

  // The token is checked before the body is read. `hello` alone needs none: it is how the Node
  // script learns that this is the hub before it sends the token (win32, `channel.ts`).
  app.addHook("onRequest", async (request, reply) => {
    if (request.routeOptions.url === HELLO_PATH && request.method === "GET") return;
    if (!authorized(request.headers.authorization)) return refuse(reply, 401);
  });

  app.get(HELLO_PATH, async (request, reply) => {
    const nonce = request.headers["x-agent-hub-nonce"];
    const port = request.socket.localPort;
    if (typeof nonce !== "string" || !NONCE.test(nonce) || port === undefined) {
      return refuse(reply, 404);
    }
    return reply
      .header("x-agent-hub-proof", hookProof(options.token, port, nonce))
      .code(204)
      .send();
  });

  app.post<{ Params: { event: string } }>("/hook/v1/:event", async (request, reply) => {
    const { event } = request.params;
    if (!isHookEvent(event)) return refuse(reply, 404);
    const body = parseBody(request.body);
    if (body === null || body.hook_event_name !== event) return refuse(reply, 400);
    const meta = parseHookMeta(body);
    if (meta === null) return refuse(reply, 400);
    // The share tool's fields (AD-45) are taken while `body` is in scope; nothing else of
    // `tool_input` or `tool_response` leaves this handler (C9).
    const share = shareFieldsOf(body);
    if (options.ignoreSession?.(meta.session_id)) {
      log.debug("hook_ignored", { reason: "listing" });
      return reply.code(204).send();
    }
    const signal: HookSignal = {
      kind: "hook",
      event,
      meta,
      fields: fieldNamesOf(body),
      pid: parsePidHeader(request.headers["x-agent-hub-pid"]),
      at: stampOf(clock),
    };
    if (share) signal.share = share;
    const subagent = subagentFieldsOf(body);
    if (subagent) signal.subagent = subagent;
    // AD-46: only the SHA-256 of the prompt leaves this handler, to tell hub answers from
    // PhpStorm ones; the text itself is never kept (C9).
    if (event === "UserPromptSubmit" && typeof body.prompt === "string") {
      signal.promptSha256 = createHash("sha256").update(body.prompt, "utf8").digest("hex");
    }
    // FB-54: the bounded background-task fields (ids and cut labels; never `command`).
    const background = backgroundFieldsOf(body);
    if (background) signal.background = background;
    if (event === "PreToolUse") {
      const sha = toolInputSha256Of(body);
      if (sha !== null) signal.toolInputSha256 = sha;
    }
    const item: Pending = {
      signal,
      payload: options.recorder ? redactPayload(body, meta, share) : null,
    };
    if (event !== "PermissionRequest" || !options.onPermissionRequest) {
      pending.set(request, item);
      return reply.code(204).send();
    }
    // Held path: `tool_input` and the suggestions stay in this local object until the core
    // has taken them (AD-51); the signal carries only the hash.
    const input = body.tool_input;
    const suggestions = body.permission_suggestions;
    const content: PermissionContent = {
      toolInput:
        input !== null && typeof input === "object" && !Array.isArray(input)
          ? (input as Record<string, unknown>)
          : {},
      suggestions: Array.isArray(suggestions) ? (suggestions as unknown[]) : null,
      toolInputSha256: toolInputSha256Of(body),
    };
    if (content.toolInputSha256 !== null) signal.toolInputSha256 = content.toolInputSha256;
    const canHold = held.size < maxHeld;
    let hold: Hold | null = null;
    if (canHold) hold = held.create(() => notifyClosed(hold?.id ?? null));
    let verdict: PermissionVerdict;
    try {
      verdict = await options.onPermissionRequest(signal, content, { holdId: hold?.id ?? null });
    } catch (error) {
      log.error("hook_apply_failed", {
        hook: signal.event,
        name: error instanceof Error ? error.name : "unknown",
      });
      verdict = { admitted: false, hold: false };
    }
    noteAdmitted(item, verdict.admitted);
    if (hold === null || !verdict.hold) {
      if (hold !== null) held.release(hold.id);
      return reply.code(204).send();
    }
    // A client that goes away first (the CLI's hook timeout, the CLI exiting) closes the
    // response before it was written; `closed` is a no-op once the core settled the hold.
    reply.raw.on("close", () => held.closed(hold.id));
    const decision = await hold.promise;
    if (decision === null) return reply.code(204).send();
    return reply.code(200).type("application/json").send(decision);
  });

  function notifyClosed(holdId: string | null): void {
    if (holdId === null) return;
    try {
      options.onHeldClosed?.(holdId);
    } catch (error) {
      log.error("hold_close_failed", { name: error instanceof Error ? error.name : "unknown" });
    }
  }

  app.setNotFoundHandler((_request, reply) => refuse(reply, 404));

  app.setErrorHandler((error, _request, reply) => {
    const code = (error as { statusCode?: unknown }).statusCode;
    const status = typeof code === "number" && code >= 400 && code < 600 ? code : 500;
    return refuse(reply, status);
  });

  // Apply only after the response went out (the 204 never waits for the reducer).
  app.addHook("onResponse", async (request) => {
    const item = pending.get(request);
    if (!item) return;
    pending.delete(request);
    setImmediate(() => apply(item));
  });

  function apply(item: Pending): void {
    const { signal } = item;
    let admitted: boolean;
    try {
      admitted = options.onHook(signal);
    } catch (error) {
      log.error("hook_apply_failed", {
        hook: signal.event,
        name: error instanceof Error ? error.name : "unknown",
      });
      return;
    }
    noteAdmitted(item, admitted);
  }

  /** Dev log and record mode for an admitted hook. */
  function noteAdmitted(item: Pending, admitted: boolean): void {
    const { signal, payload } = item;
    if (!admitted) return;
    if (options.dev) {
      // `receivedAt`: the ingress receive time (wall ms), the start of the latency checks.
      log.debug("hook_received", {
        hook: signal.event,
        sessionId: signal.meta.session_id,
        receivedAt: signal.at.wall,
      });
    }
    if (payload && options.recorder) options.recorder.write(signal.at.wall, payload);
  }

  return app;
}

export interface StartHookIngressOptions extends HookIngressOptions {
  port: number;
  host?: string;
}

/** Builds the ingress and binds it (exclusive: EADDRINUSE is the single-instance guard). */
export async function startHookIngress(options: StartHookIngressOptions): Promise<FastifyInstance> {
  const app = buildHookIngress(options);
  try {
    await app.listen({ port: options.port, host: options.host ?? "127.0.0.1" });
  } catch (error) {
    await app.close();
    throw error;
  }
  return app;
}

export function boundPort(app: FastifyInstance): number {
  const address = app.server.address();
  return typeof address === "object" && address !== null ? address.port : 0;
}
