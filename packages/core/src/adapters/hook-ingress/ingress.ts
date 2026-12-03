/**
 * The hook ingress (AD-6, AD-27) on `127.0.0.1:<hookPort>`: `POST /hook/v1/<Event>` from the
 * shim. It checks the token before the body is read, parses the payload, keeps only the
 * `HookMeta` whitelist, answers 204 with no body (for `PermissionRequest` that means "no
 * decision"), and only after the response went out applies the hook signal. Every response
 * has an empty body. The raw body is never logged, stored or passed on; refusals log
 * `hook_rejected {status}` only.
 *
 * Statuses: 401 bad or missing token; 404 other path, method or event; 400 invalid JSON, not an
 * object, a path event that differs from `hook_event_name`, or no `session_id`; 413 above
 * 8 MiB; 204 accepted.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { type Clock, type HookSignal, stampOf, systemClock } from "../../domain/signals.ts";
import type { Logger } from "../../log.ts";
import {
  fieldNamesOf,
  isHookEvent,
  parseHookMeta,
  type RecordedValue,
  redactPayload,
  shareFieldsOf,
  subagentFieldsOf,
} from "./meta.ts";
import type { HookRecorder } from "./record.ts";

export const HOOK_BODY_LIMIT = 8 * 1024 * 1024;

export interface HookIngressOptions {
  /** The token of `hook.token`; requests carry `Authorization: Bearer <token>`. */
  token: string;
  /**
   * Applies one hook signal, after its 204 was sent. Returns true when the hook was admitted
   * (its session is known or its `cwd` is under a registered root).
   */
  onHook: (signal: HookSignal) => boolean;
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

  // The token is checked before the body is read.
  app.addHook("onRequest", async (request, reply) => {
    if (!authorized(request.headers.authorization)) return refuse(reply, 401);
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
    pending.set(request, {
      signal,
      payload: options.recorder ? redactPayload(body, meta, share) : null,
    });
    return reply.code(204).send();
  });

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
    const { signal, payload } = item;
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
