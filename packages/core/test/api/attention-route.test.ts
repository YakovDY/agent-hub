/**
 * E03 story 4 criterion 5 through the API: a PhpStorm (plugin-held) prompt whose held hook
 * connection was lost is answered through the plugin route's `answer_tool` (AD-56). The real
 * hook ingress and Swttch registry adapter run against a fake registry dir and a fake control
 * route on `127.0.0.1:0`; a node-http fake shim posts the hooks and drops its connection. No
 * Swttch and no `claude` run here.
 */
import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  Attention,
  AttentionAnswerAccepted,
  type AttentionEventData,
  type AttentionSummary,
  CommandRejected,
  ErrorCodes,
  type EventEnvelope,
  ProjectsRegisterAccepted,
} from "@agent-hub/contract";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { createLogger } from "../../src/log.ts";
import { boundPort, startHookIngress } from "../../src/providers/claude/hook-ingress/ingress.ts";
import type { RegistryFs } from "../../src/providers/claude/swttch/registry.ts";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";
import { type DeviceClient, newCommandId } from "../support/device-client.ts";
import { shimPost } from "../support/fake-shim.ts";
import { createSandbox, type Sandbox } from "../support/sandbox.ts";

const HOOK_TOKEN = "dGVzdHRva2VudGVzdHRva2VudGVzdHRva2VudGVzdHQ";
const SESSION = "5f0c2a8e-3b1d-4c6e-9a7f-2d4b8e1c0a93";
const PID = 4711;
const OWNER = 4702;
const DIR = "/reg";
const MARKER = "secret-marker-7731.txt";
const INPUT = { command: `touch ${MARKER}` };
const BACKEND = (version: string) =>
  `/Users/u/Library/plugins/swttch/claude-code-gui/${version}/backend/backend.mjs`;
const ALL_ACTIONS = [
  "interrupt",
  "send_message",
  "answer_tool",
  "activity",
  "release",
  "start_session",
];

class FakeFs implements RegistryFs {
  readonly files = new Map<string, string>();
  readDirs = 0;
  async readDir(): Promise<string[]> {
    this.readDirs += 1;
    return [...this.files.keys()];
  }
  async readFile(path: string): Promise<string> {
    const text = this.files.get(path.slice(DIR.length + 1));
    if (text === undefined) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    return text;
  }
  watch() {
    return { close() {} };
  }
}

interface Seen {
  token: string | undefined;
  raw: string;
  action: string;
}

class FakeRoute {
  readonly seen: Seen[] = [];
  actions = ALL_ACTIONS;
  /** HTTP status of `answer_tool`. */
  answerStatus = 200;
  server: Server;
  port = 0;
  constructor() {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        const { action } = JSON.parse(raw) as { action: string };
        const token = req.headers["x-ccg-token"];
        this.seen.push({ token: typeof token === "string" ? token : undefined, raw, action });
        res.setHeader("content-type", "application/json");
        if (action === "capabilities") {
          res.end(JSON.stringify({ ok: true, actions: this.actions }));
        } else {
          res.statusCode = this.answerStatus;
          res.end('{"ok":true}');
        }
      });
    });
  }
  async listen(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    this.port = (this.server.address() as AddressInfo).port;
  }
  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
  actionsSeen(): string[] {
    return this.seen.map((call) => call.action);
  }
  answers(): Seen[] {
    return this.seen.filter((call) => call.action === "answer_tool");
  }
}

interface Ctx {
  api: TestApi;
  client: DeviceClient;
  sandbox: Sandbox;
  route: FakeRoute;
  fs: FakeFs;
  root: string;
  events: EventEnvelope[];
  ingress: FastifyInstance;
  port: number;
  token: string;
}

const open: Ctx[] = [];

async function setup(
  options: { fallback?: boolean; version?: string; actions?: string[] } = {},
): Promise<Ctx> {
  const sandbox = createSandbox("api-attention-route");
  const fs = new FakeFs();
  const route = new FakeRoute();
  if (options.actions) route.actions = options.actions;
  await route.listen();
  const api = await createTestApi({
    homeDir: sandbox.dir("home"),
    swttch: { fs, dir: DIR, isAlive: () => true },
    attention: { pluginAnswerFallback: options.fallback ?? true },
  });
  const client = await pairedDevice(api, "Desk Mac");
  const root = sandbox.dir("home/proj");
  const registered = await client.command("projects.register", {
    commandId: newCommandId(),
    path: root,
  });
  ProjectsRegisterAccepted.parse(registered.body);
  const events: EventEnvelope[] = [];
  api.bus.subscribe((event) => events.push(event));
  const ingress = await startHookIngress({
    port: 0,
    token: HOOK_TOKEN,
    onHook: (signal) => api.apply(signal).some((change) => change.kind === "hookSeen"),
    onPermissionRequest: (signal, content, hold) => {
      const admitted = api.apply(signal).some((change) => change.kind === "hookSeen");
      if (!admitted) return { admitted, hold: false };
      return {
        admitted,
        hold: api.attention.holdPermission(signal, content, hold.holdId) === "hold",
      };
    },
    held: api.held,
    onHeldClosed: (holdId) => api.attention.connectionClosed(holdId),
    log: createLogger({ dir: null }),
  });
  const ctx: Ctx = {
    api,
    client,
    sandbox,
    route,
    fs,
    root,
    events,
    ingress,
    port: boundPort(ingress),
    token: `tok-${randomBytes(12).toString("hex")}`,
  };
  open.push(ctx);
  // The session is plugin-held: a poll row with the entry's PID and a registry entry.
  const now = Date.now();
  api.apply({
    kind: "poll",
    rows: [
      {
        cwd: root,
        kind: "interactive",
        startedAt: now - 60_000,
        pid: PID,
        sessionId: SESSION,
        status: "busy",
      },
    ] as never,
    startedAt: { wall: now, mono: performance.now() },
    endedAt: { wall: now, mono: performance.now() },
  });
  fs.files.set(
    "entry.json",
    JSON.stringify({
      pid: PID,
      sessionId: SESSION,
      workingDir: root,
      startedAt: "2026-12-03T10:00:00.000Z",
      owner: { pid: OWNER, argv1: BACKEND(options.version ?? "0.39.2") },
      control: { port: route.port, token: ctx.token },
    }),
  );
  await api.registry?.rescan();
  const deadline = Date.now() + 5000;
  while (api.roster.pluginRoute(SESSION)?.state === "pending") {
    if (Date.now() > deadline) throw new Error("capabilities never answered");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return ctx;
}

afterEach(async () => {
  for (const ctx of open.splice(0)) {
    ctx.api.held.releaseAll();
    await ctx.ingress.close();
    await ctx.api.close();
    await ctx.route.close();
    ctx.sandbox.remove();
  }
});

async function until<T>(what: string, check: () => T | null | undefined, ms = 5000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value !== null && value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function send(ctx: Ctx, event: string, extra: Record<string, unknown> = {}) {
  return shimPost(ctx.port, HOOK_TOKEN, event, {
    hook_event_name: event,
    session_id: SESSION,
    cwd: ctx.root,
    prompt_id: "p1",
    tool_name: "Bash",
    ...extra,
  });
}

function summaries(ctx: Ctx, type: string): AttentionSummary[] {
  return ctx.events
    .filter((event) => event.type === type)
    .map((event) => (event.data as AttentionEventData).attention);
}

/** A held prompt whose shim connection then drops (the hook expired or the shim was lost). */
async function releasedPrompt(ctx: Ctx, toolUseId = "toolu_1"): Promise<AttentionSummary> {
  const pre = await send(ctx, "PreToolUse", { tool_use_id: toolUseId, tool_input: INPUT }).done;
  expect(pre.status).toBe(204);
  const shim = send(ctx, "PermissionRequest", { tool_input: INPUT });
  const opened = await until("attention.opened", () => summaries(ctx, "attention.opened")[0]);
  expect(opened.channel).toBe("hook");
  shim.abort();
  await until("channel moved", () =>
    summaries(ctx, "attention.updated").find((a) => a.id === opened.id),
  );
  return opened;
}

function answer(ctx: Ctx, body: Record<string, unknown>) {
  return ctx.client.command("attention.answer", { commandId: newCommandId(), ...body });
}

function rejection(result: { status: number; body: unknown }) {
  return { status: result.status, ...CommandRejected.parse(result.body).error };
}

function current(ctx: Ctx, id: string): AttentionSummary {
  const found = ctx.api.attention.get(id);
  if (!found) throw new Error("unknown");
  return found.summary;
}

describe("released plugin prompt answered through answer_tool", { timeout: 30_000 }, () => {
  it("allow sends the exact body with the plugin's token and resolves answered_in_hub", async () => {
    const ctx = await setup();
    const opened = await releasedPrompt(ctx);
    expect(current(ctx, opened.id)).toMatchObject({
      channel: "route",
      answerable: true,
      answerAt: null,
      state: "open",
    });
    const result = await answer(ctx, { attentionId: opened.id, behavior: "allow" });
    expect(result.status).toBe(200);
    expect(AttentionAnswerAccepted.parse(result.body).result.attention).toMatchObject({
      state: "answered_in_hub",
      decision: "allow",
      channel: "route",
      deviceName: "Desk Mac",
    });
    const [call] = ctx.route.answers();
    expect(call?.token).toBe(ctx.token);
    expect(call?.raw).toBe(
      JSON.stringify({
        sessionId: SESSION,
        action: "answer_tool",
        toolUseId: "toolu_1",
        approved: true,
        updatedInput: INPUT,
      }),
    );
    // Only `capabilities` and `answer_tool` ever reach the route.
    expect(new Set(ctx.route.actionsSeen())).toEqual(new Set(["capabilities", "answer_tool"]));
    // Content rule: nothing of the input, the token or the reason reaches events or logs.
    const outside = JSON.stringify([ctx.events, ctx.api.logLines]);
    expect(outside).not.toContain(MARKER);
    expect(outside).not.toContain(ctx.token);
    const stored = ctx.api.db
      .prepare("SELECT detail_json, input_json FROM attention_requests")
      .all();
    expect(stored).toEqual([{ detail_json: null, input_json: null }]);
    const read = await ctx.client.http({
      method: "GET",
      url: `/api/v1/attention/${opened.id}`,
      token: ctx.client.token ?? "",
    });
    expect(Attention.parse(read.body).detail).toBeNull();
  });

  it("deny sends the user's reason; a session-scope suggestion is a 400", async () => {
    const ctx = await setup();
    const opened = await releasedPrompt(ctx);
    const bad = await answer(ctx, {
      attentionId: opened.id,
      behavior: "allow",
      suggestionId: "sug_0",
    });
    expect(rejection(bad)).toMatchObject({ status: 400, code: ErrorCodes.badRequest });
    expect(ctx.route.answers()).toEqual([]);
    const result = await answer(ctx, {
      attentionId: opened.id,
      behavior: "deny",
      message: "Not that one",
    });
    expect(result.status).toBe(200);
    expect(ctx.route.answers()[0]?.raw).toBe(
      JSON.stringify({
        sessionId: SESSION,
        action: "answer_tool",
        toolUseId: "toolu_1",
        approved: false,
        reason: "Not that one",
      }),
    );
  });

  it.each([
    ["the backend lists no answer_tool", { capability: false }],
    ["pluginAnswerFallback is off", { fallback: false }],
    ["the backend is not Swttch 0.39.x", { version: "0.40.0" }],
  ] as const)(
    "%s: channel none, answerAt phpstorm, answer is 422 and no call is made",
    async (_name, change) => {
      const ctx = await setup({
        ...("fallback" in change ? { fallback: change.fallback } : {}),
        ...("version" in change ? { version: change.version } : {}),
        ...("capability" in change ? { actions: ["interrupt", "send_message"] } : {}),
      });
      const opened = await releasedPrompt(ctx);
      expect(current(ctx, opened.id)).toMatchObject({
        state: "open",
        channel: "none",
        answerable: false,
        answerAt: "phpstorm",
      });
      const result = await answer(ctx, { attentionId: opened.id, behavior: "allow" });
      expect(rejection(result)).toMatchObject({ status: 422, code: ErrorCodes.notAnswerable });
      expect(ctx.route.answers()).toEqual([]);
    },
  );

  it("route 404: the request is gone after a rescan and the command is 409 already_resolved", async () => {
    const ctx = await setup();
    const opened = await releasedPrompt(ctx);
    ctx.route.answerStatus = 404;
    const scans = ctx.fs.readDirs;
    const result = await answer(ctx, { attentionId: opened.id, behavior: "allow" });
    expect(rejection(result)).toMatchObject({ status: 409, code: ErrorCodes.alreadyResolved });
    expect(ctx.fs.readDirs).toBeGreaterThan(scans);
    expect(current(ctx, opened.id)).toMatchObject({ state: "gone", resolvedBy: "elsewhere" });
  });

  it("route 409 (busy): 502 channel_failed and the request stays open on the route", async () => {
    const ctx = await setup();
    const opened = await releasedPrompt(ctx);
    ctx.route.answerStatus = 409;
    const result = await answer(ctx, { attentionId: opened.id, behavior: "allow" });
    expect(rejection(result)).toMatchObject({ status: 502, code: ErrorCodes.channelFailed });
    expect(current(ctx, opened.id)).toMatchObject({ state: "open", channel: "route" });
    ctx.route.answerStatus = 200;
    const again = await answer(ctx, { attentionId: opened.id, behavior: "allow" });
    expect(again.status).toBe(200);
  });

  it("route 500: 502 channel_failed, then channel none with answerAt phpstorm, for good", async () => {
    const ctx = await setup();
    const opened = await releasedPrompt(ctx);
    ctx.route.answerStatus = 500;
    const result = await answer(ctx, { attentionId: opened.id, behavior: "allow" });
    expect(rejection(result)).toMatchObject({ status: 502, code: ErrorCodes.channelFailed });
    expect(current(ctx, opened.id)).toMatchObject({
      state: "open",
      channel: "none",
      answerAt: "phpstorm",
    });
    expect(ctx.route.answers()).toHaveLength(1);
    const again = await answer(ctx, { attentionId: opened.id, behavior: "allow" });
    expect(rejection(again)).toMatchObject({ status: 422, code: ErrorCodes.notAnswerable });
    expect(ctx.route.answers()).toHaveLength(1);
  });
});
