/**
 * `sessions.sendMessage` / `sessions.interrupt` on PhpStorm-plugin-held sessions (E02 story 5,
 * criteria 1–6 and every row of the plan's I/O matrix): the real Swttch registry adapter on a
 * fake registry dir, a fake control route on `127.0.0.1:0` serving the recorded 0.39.1 replies,
 * live poll rows with the entry's PID. No Swttch and no `claude` run here.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  CommandRejected,
  type EventEnvelope,
  ProjectsRegisterAccepted,
  SessionsInterruptAccepted,
  SessionsSendMessageAccepted,
} from "@agent-hub/contract";
import type { AgentRow } from "@agent-hub/provider-claude/agents-poller/row";
import type { HookEventName, HookMeta } from "@agent-hub/provider-claude/hook-ingress/meta";
import type { RegistryFs } from "@agent-hub/provider-claude/swttch/registry";
import { afterEach, describe, expect, it } from "vitest";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";
import { type DeviceClient, newCommandId } from "../support/device-client.ts";
import { createSandbox, type Sandbox } from "../support/sandbox.ts";
import { userMessage } from "../support/transcript.ts";

const SESSION = "5f0c2a8e-3b1d-4c6e-9a7f-2d4b8e1c0a93";
const OTHER = "6a1d3b9f-4c2e-4d7f-8b8a-3e5c9f2d1b04";
const BG = "7b2e4c0a-5d3f-4e8a-9c9b-4f6d0a3e2c15";
const PID = 4711;
const OWNER = 4702;
const DIR = "/reg";
const ALL_ACTIONS = JSON.parse(
  readFileSync(new URL("../../fixtures/swttch-0.39.1/capabilities.json", import.meta.url), "utf8"),
) as { actions: string[] };
const fixture = (name: string): string =>
  readFileSync(new URL(`../../fixtures/swttch-0.39.1/${name}.json`, import.meta.url), "utf8");

/** A registry dir that is a map of file names to text. */
class FakeFs implements RegistryFs {
  readonly files = new Map<string, string>();
  async readDir(): Promise<string[]> {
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
  body: { sessionId: string; action: string; text?: string; messageUuid?: string };
}

/** A fake control route: records every call and answers with the recorded fixtures. */
class FakeRoute {
  readonly seen: Seen[] = [];
  actions: string[] = ALL_ACTIONS.actions;
  /** HTTP status for `send_message` / `interrupt` (default 200). */
  controlStatus = 200;
  server: Server;
  port = 0;
  constructor() {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        const body = JSON.parse(raw) as Seen["body"];
        const token = req.headers["x-ccg-token"];
        this.seen.push({ token: typeof token === "string" ? token : undefined, raw, body });
        res.setHeader("content-type", "application/json");
        if (body.action === "capabilities") {
          res.end(JSON.stringify({ ok: true, actions: this.actions }));
        } else {
          res.statusCode = this.controlStatus;
          res.end(this.controlStatus === 200 ? fixture("send-message") : '{"ok":false}');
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
    return this.seen.map((call) => call.body.action);
  }
  controlCalls(): Seen[] {
    return this.seen.filter((call) => call.body.action !== "capabilities");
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
  token: string;
}

const open: Ctx[] = [];

async function setup(): Promise<Ctx> {
  const sandbox = createSandbox("api-plugin");
  const fs = new FakeFs();
  const route = new FakeRoute();
  await route.listen();
  const api = await createTestApi({
    homeDir: sandbox.dir("home"),
    swttch: { fs, dir: DIR, isAlive: () => true },
  });
  const client = await pairedDevice(api);
  const root = sandbox.dir("home/proj");
  const registered = await client.command("projects.register", {
    commandId: newCommandId(),
    path: root,
  });
  ProjectsRegisterAccepted.parse(registered.body);
  const events: EventEnvelope[] = [];
  api.bus.subscribe((event) => events.push(event));
  const ctx: Ctx = {
    api,
    client,
    sandbox,
    route,
    fs,
    root,
    events,
    token: `tok-${randomBytes(12).toString("hex")}`,
  };
  open.push(ctx);
  return ctx;
}

afterEach(async () => {
  for (const ctx of open.splice(0)) {
    await ctx.api.close();
    await ctx.route.close();
    ctx.sandbox.remove();
  }
});

/** Writes the recorded entry, pointed at the fake route, and rescans (capabilities included). */
async function admit(ctx: Ctx, sessionId = SESSION, file = "entry.json"): Promise<void> {
  const entry = JSON.parse(fixture("registry-entry")) as Record<string, unknown>;
  ctx.fs.files.set(
    file,
    JSON.stringify({
      ...entry,
      pid: PID,
      sessionId,
      workingDir: ctx.root,
      owner: { pid: OWNER, argv1: "/path/to/backend.js" },
      control: { port: ctx.route.port, token: ctx.token },
    }),
  );
  await ctx.api.registry?.rescan();
  // `capabilities` runs in the background: wait until the route state is known.
  const deadline = Date.now() + 5000;
  while (ctx.api.roster.pluginRoute(sessionId)?.state === "pending") {
    if (Date.now() > deadline) throw new Error("capabilities never answered");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function poll(ctx: Ctx, rows: Array<Partial<AgentRow>>): void {
  const now = Date.now();
  ctx.api.apply({
    kind: "poll",
    rows: rows.map((row) => ({
      cwd: ctx.root,
      kind: "interactive",
      startedAt: now - 60_000,
      pid: PID,
      status: "idle",
      ...row,
    })) as AgentRow[],
    startedAt: { wall: now, mono: now },
    endedAt: { wall: now, mono: now },
  });
}

function hook(ctx: Ctx, event: HookEventName, sessionId = SESSION): void {
  ctx.api.apply({
    kind: "hook",
    event,
    meta: { session_id: sessionId, cwd: ctx.root } as HookMeta,
    fields: [],
    pid: PID,
    at: { wall: Date.now(), mono: performance.now() },
  });
}

function send(ctx: Ctx, text = "Hello from the hub", sessionId = SESSION) {
  return ctx.client.command("sessions.sendMessage", { commandId: newCommandId(), sessionId, text });
}

function interrupt(ctx: Ctx, sessionId = SESSION) {
  return ctx.client.command("sessions.interrupt", { commandId: newCommandId(), sessionId });
}

function rejection(answer: { status: number; body: unknown }) {
  return { status: answer.status, ...CommandRejected.parse(answer.body).error };
}

const wire = (ctx: Ctx, sessionId = SESSION) => ctx.api.roster.wireSession(sessionId);

describe("plugin-held sessions: steer and routing", () => {
  it("sends a message through the route: exact body, token header, delivery plugin", async () => {
    const ctx = await setup();
    poll(ctx, [{ sessionId: SESSION }]);
    await admit(ctx);
    expect(wire(ctx)).toMatchObject({
      holder: "plugin",
      steer: { message: true, interrupt: false, continue: false, stop: false, reason: null },
    });
    const text = 'Grüß dich — 日本語 🎉 "quoted"\nline two';
    const answer = await send(ctx, text);
    expect(answer.status).toBe(200);
    const result = SessionsSendMessageAccepted.parse(answer.body).result;
    expect(result).toMatchObject({ delivery: "plugin" });
    expect(result.messageId).toMatch(/^msg_/);
    const [call] = ctx.route.controlCalls();
    expect(call?.token).toBe(ctx.token);
    expect(call?.body).toMatchObject({ sessionId: SESSION, action: "send_message", text });
    expect(call?.body.text).toBe(text);
    expect(Buffer.from(call?.body.text ?? "").equals(Buffer.from(text))).toBe(true);
    expect(call?.body.messageUuid).toMatch(/^[0-9a-f-]{36}$/);
    // FB-120: the answer names the message as its conversation items will.
    expect(result.agentMessageId).toBe(call?.body.messageUuid);
    expect(Object.keys(call?.body ?? {}).sort()).toEqual([
      "action",
      "messageUuid",
      "sessionId",
      "text",
    ]);
    // A second message gets its own uuid.
    await send(ctx, "again");
    const [, second] = ctx.route.controlCalls();
    expect(second?.body.messageUuid).not.toBe(call?.body.messageUuid);
    expect(new Set(ctx.route.actionsSeen())).toEqual(new Set(["capabilities", "send_message"]));
  });

  it("interrupts a working session; an idle one is refused without a call", async () => {
    const ctx = await setup();
    poll(ctx, [{ sessionId: SESSION, status: "busy" }]);
    await admit(ctx);
    expect(wire(ctx)?.steer).toMatchObject({ message: true, interrupt: true });
    const answer = await interrupt(ctx);
    expect(answer.status).toBe(200);
    expect(SessionsInterruptAccepted.parse(answer.body).result).toEqual({
      delivery: "plugin",
      messageId: null,
    });
    expect(ctx.route.controlCalls().map((call) => call.raw)).toEqual([
      JSON.stringify({ sessionId: SESSION, action: "interrupt" }),
    ]);

    poll(ctx, [{ sessionId: SESSION, status: "idle" }]);
    const before = ctx.route.controlCalls().length;
    expect(rejection(await interrupt(ctx))).toMatchObject({
      status: 409,
      code: "session_not_working",
    });
    expect(ctx.route.controlCalls()).toHaveLength(before);
  });

  it("answers 409 channel_busy when the route is not accepting input", async () => {
    const ctx = await setup();
    poll(ctx, [{ sessionId: SESSION }]);
    await admit(ctx);
    ctx.route.controlStatus = 409;
    expect(rejection(await send(ctx))).toMatchObject({ status: 409, code: "channel_busy" });
  });

  it("on 404 rescans: entry removed gives session_not_live, entry kept gives channel_failed", async () => {
    const kept = await setup();
    poll(kept, [{ sessionId: SESSION }]);
    await admit(kept);
    kept.route.controlStatus = 404;
    expect(rejection(await send(kept))).toMatchObject({ status: 502, code: "channel_failed" });
    expect(wire(kept)?.holder).toBe("plugin");

    const gone = await setup();
    poll(gone, [{ sessionId: SESSION }]);
    await admit(gone);
    gone.route.controlStatus = 404;
    gone.fs.files.clear();
    expect(rejection(await send(gone))).toMatchObject({ status: 409, code: "session_not_live" });
  });

  it("route down: channel_failed with plugin_route_failing, capabilities rechecked, steer follows", async () => {
    const ctx = await setup();
    poll(ctx, [{ sessionId: SESSION }]);
    await admit(ctx);
    await ctx.route.close();
    const answer = await send(ctx);
    expect(rejection(answer)).toMatchObject({
      status: 502,
      code: "channel_failed",
      details: { reason: "plugin_route_failing" },
    });
    expect(wire(ctx)?.steer).toMatchObject({
      message: false,
      interrupt: false,
      reason: "plugin_route_failing",
    });
    expect(ctx.api.roster.health.swttch).toBe("failing");
    expect(
      ctx.events.some(
        (event) =>
          event.type === "session.updated" &&
          JSON.stringify(event).includes("plugin_route_failing"),
      ),
    ).toBe(true);
    // A failed backend: the command is unsupported and the route is not called again.
    const second = await send(ctx);
    expect(rejection(second)).toMatchObject({ status: 422, code: "unsupported" });
  });

  it("capabilities without send_message: steer false, unsupported, route never called", async () => {
    const ctx = await setup();
    ctx.route.actions = ["interrupt", "activity"];
    poll(ctx, [{ sessionId: SESSION, status: "busy" }]);
    await admit(ctx);
    expect(wire(ctx)?.steer).toMatchObject({
      message: false,
      interrupt: true,
      reason: "plugin_route_missing",
    });
    expect(rejection(await send(ctx))).toMatchObject({ status: 422, code: "unsupported" });
    expect(ctx.route.controlCalls()).toEqual([]);
  });

  it("an accepted send changes no state; a hook sets working and the transcript shows the text", async () => {
    const ctx = await setup();
    poll(ctx, [{ sessionId: SESSION }]);
    await admit(ctx);
    const before = wire(ctx)?.state;
    expect((await send(ctx, "Please continue")).status).toBe(200);
    expect(wire(ctx)?.state).toBe(before);
    // The route's `activity` still says idle; the hub never asks.
    expect(ctx.route.actionsSeen()).not.toContain("activity");
    hook(ctx, "UserPromptSubmit");
    expect(wire(ctx)?.state).toBe("working");
    ctx.api.conversationSdk.set(SESSION, [userMessage(SESSION, "Please continue")]);
    const page = await ctx.client.http({
      method: "GET",
      url: `/api/v1/sessions/${SESSION}/conversation`,
      token: ctx.client.token ?? "",
    });
    expect(JSON.stringify(page.body)).toContain("Please continue");
  });

  it("terminal and background sessions keep their reason and are unsupported", async () => {
    const ctx = await setup();
    // No registry entry for these: a terminal session and a background one.
    poll(ctx, [
      { sessionId: OTHER, pid: 5001 },
      { sessionId: BG, pid: 5002, kind: "background", id: "bg01", state: "working" },
    ]);
    expect(wire(ctx, OTHER)?.steer).toMatchObject({ message: false, reason: "terminal_session" });
    expect(wire(ctx, BG)?.steer).toMatchObject({ message: false, reason: "background_session" });
    expect(rejection(await send(ctx, "x", OTHER))).toMatchObject({
      status: 422,
      code: "unsupported",
      details: { reason: "terminal_session" },
    });
    expect(rejection(await send(ctx, "x", BG))).toMatchObject({
      status: 422,
      code: "unsupported",
      details: { reason: "background_session" },
    });
    expect(ctx.route.seen).toEqual([]);
  });

  it("never lets the control token or the text reach a log line, event or response", async () => {
    const ctx = await setup();
    poll(ctx, [{ sessionId: SESSION, status: "busy" }]);
    await admit(ctx);
    const text = `secret-body-${randomBytes(6).toString("hex")}`;
    const answers = [await send(ctx, text), await interrupt(ctx)];
    ctx.route.controlStatus = 502;
    answers.push(await send(ctx, text));
    answers.push(
      await ctx.client.http({
        method: "GET",
        url: "/api/v1/snapshot",
        token: ctx.client.token ?? "",
      }),
    );
    const everything = [
      ...ctx.api.logLines,
      ...ctx.events.map((event) => JSON.stringify(event)),
      ...answers.map((answer) => JSON.stringify(answer.body)),
    ].join("\n");
    expect(everything).not.toContain(ctx.token);
    expect(everything).not.toContain(text);
    expect(new Set(ctx.route.actionsSeen())).toEqual(
      new Set(["capabilities", "send_message", "interrupt"]),
    );
  });
});

describe("plugin-held sessions: sessions.setModel (FB-72, Swttch set_model)", () => {
  const setModel = (ctx: Ctx, extra: Record<string, unknown> = { model: "sonnet" }) =>
    ctx.client.command("sessions.setModel", {
      commandId: newCommandId(),
      sessionId: SESSION,
      ...extra,
    });

  it("sends set_model with the exact body, answers the requested model, and offers model only", async () => {
    const ctx = await setup();
    poll(ctx, [{ sessionId: SESSION }]);
    await admit(ctx);
    expect(wire(ctx)?.steer).toMatchObject({
      model: true,
      effort: false,
      settingsReason: "plugin_no_effort",
    });
    const answer = await setModel(ctx);
    expect(answer.status).toBe(200);
    expect(ctx.route.controlCalls().map((call) => call.raw)).toEqual([
      JSON.stringify({ sessionId: SESSION, action: "set_model", model: "sonnet" }),
    ]);
    expect(ctx.route.controlCalls()[0]?.token).toBe(ctx.token);
    // The pending switch shows in the session until the transcript's model changes.
    expect(wire(ctx)?.model?.value).toBe("sonnet");
  });

  it("refuses an effort part whole: 422 plugin_no_effort and no call", async () => {
    const ctx = await setup();
    poll(ctx, [{ sessionId: SESSION }]);
    await admit(ctx);
    expect(rejection(await setModel(ctx, { model: "sonnet", effort: "high" }))).toMatchObject({
      status: 422,
      code: "unsupported",
      details: { reason: "plugin_no_effort" },
    });
    expect(ctx.route.controlCalls()).toHaveLength(0);
  });

  it("maps 409 to channel_busy and 404 to channel_failed", async () => {
    const busy = await setup();
    poll(busy, [{ sessionId: SESSION }]);
    await admit(busy);
    busy.route.controlStatus = 409;
    expect(rejection(await setModel(busy))).toMatchObject({ status: 409, code: "channel_busy" });
    expect(wire(busy)?.model?.value).not.toBe("sonnet");

    const held = await setup();
    poll(held, [{ sessionId: SESSION }]);
    await admit(held);
    held.route.controlStatus = 404;
    expect(rejection(await setModel(held))).toMatchObject({ status: 502, code: "channel_failed" });
  });

  it("maps a 400 from the route to bad_request", async () => {
    const ctx = await setup();
    poll(ctx, [{ sessionId: SESSION }]);
    await admit(ctx);
    ctx.route.controlStatus = 400;
    expect(rejection(await setModel(ctx))).toMatchObject({ status: 400, code: "bad_request" });
  });

  it("is refused without a call when the route does not list set_model", async () => {
    const ctx = await setup();
    ctx.route.actions = ctx.route.actions.filter((action) => action !== "set_model");
    poll(ctx, [{ sessionId: SESSION }]);
    await admit(ctx);
    expect(wire(ctx)?.steer).toMatchObject({ model: false, settingsReason: "plugin_no_set_model" });
    expect(rejection(await setModel(ctx))).toMatchObject({
      status: 422,
      code: "unsupported",
      details: { reason: "plugin_no_set_model" },
    });
    expect(ctx.route.controlCalls()).toHaveLength(0);
  });
});

describe("permission mode (FB-110)", () => {
  const setMode = (ctx: Ctx, mode: string, sessionId = SESSION) =>
    ctx.client.command("sessions.setPermissionMode", {
      commandId: newCommandId(),
      sessionId,
      mode,
    });

  /** A main-agent or subagent hook that names the mode the agent runs in. */
  function modeHook(ctx: Ctx, mode: string, extra: Partial<HookMeta> = {}, sessionId = SESSION) {
    ctx.api.apply({
      kind: "hook",
      event: "UserPromptSubmit",
      meta: { session_id: sessionId, cwd: ctx.root, permission_mode: mode, ...extra } as HookMeta,
      fields: [],
      pid: PID,
      at: { wall: Date.now(), mono: performance.now() },
    });
  }

  async function held(): Promise<Ctx> {
    const ctx = await setup();
    poll(ctx, [{ sessionId: SESSION }]);
    await admit(ctx);
    return ctx;
  }

  it("is unknown until a main-agent hook names it; a subagent's hook never sets it", async () => {
    const ctx = await held();
    expect(wire(ctx)?.permissionMode ?? null).toBeNull();
    modeHook(ctx, "bypassPermissions", { agent_id: "sub1" });
    expect(wire(ctx)?.permissionMode ?? null).toBeNull();
    modeHook(ctx, "acceptEdits");
    expect(wire(ctx)?.permissionMode).toBe("acceptEdits");
  });

  it("switches through set_permission_mode with the exact body and records one item", async () => {
    const ctx = await held();
    modeHook(ctx, "default");
    expect(wire(ctx)?.steer).toMatchObject({ permissionMode: true, permissionModeReason: null });
    const answer = await setMode(ctx, "plan");
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ result: { permissionMode: "plan" } });
    expect(ctx.route.controlCalls().map((call) => call.raw)).toEqual([
      JSON.stringify({ sessionId: SESSION, action: "set_permission_mode", mode: "plan" }),
    ]);
    ctx.api.conversationSdk.set(SESSION, [userMessage(SESSION, "Please continue")]);
    const page = await ctx.client.http({
      method: "GET",
      url: `/api/v1/sessions/${SESSION}/conversation`,
      token: ctx.client.token ?? "",
    });
    expect(JSON.stringify(page.body)).toContain(
      '"permissionChange":{"from":"default","to":"plan","source":"hub"',
    );
  });

  it("never asks the route for bypassPermissions", async () => {
    const ctx = await held();
    modeHook(ctx, "bypassPermissions");
    expect(rejection(await setMode(ctx, "bypassPermissions"))).toMatchObject({
      status: 400,
      code: "bad_request",
    });
    expect(ctx.route.controlCalls()).toHaveLength(0);
  });

  it.each([
    [400, 400, "bad_request"],
    [404, 502, "channel_failed"],
    [409, 409, "channel_busy"],
  ])("maps a route %i to %i %s", async (route, status, code) => {
    const ctx = await held();
    modeHook(ctx, "default");
    ctx.route.controlStatus = route;
    expect(rejection(await setMode(ctx, "plan"))).toMatchObject({ status, code });
    expect(wire(ctx)?.permissionMode).toBe("default");
  });

  it("is refused without a call when the route does not list the action", async () => {
    const ctx = await setup();
    ctx.route.actions = ctx.route.actions.filter((action) => action !== "set_permission_mode");
    poll(ctx, [{ sessionId: SESSION }]);
    await admit(ctx);
    expect(wire(ctx)?.steer).toMatchObject({
      permissionMode: false,
      permissionModeReason: "plugin_no_set_permission_mode",
    });
    expect(rejection(await setMode(ctx, "plan"))).toMatchObject({
      status: 422,
      details: { reason: "plugin_no_set_permission_mode" },
    });
    expect(ctx.route.controlCalls()).toHaveLength(0);
  });

  it("is unsupported for terminal and background sessions, unknown sessions are 404", async () => {
    const ctx = await setup();
    poll(ctx, [
      { sessionId: OTHER, pid: 5001 },
      { sessionId: BG, pid: 5002, kind: "background", id: "bg01", state: "working" },
    ]);
    expect(rejection(await setMode(ctx, "plan", OTHER))).toMatchObject({
      status: 422,
      details: { reason: "terminal_session" },
    });
    expect(rejection(await setMode(ctx, "plan", BG))).toMatchObject({
      status: 422,
      details: { reason: "background_session" },
    });
    expect(rejection(await setMode(ctx, "plan", "nope"))).toMatchObject({ status: 404 });
    expect((await setMode(ctx, "dontAsk", OTHER)).status).toBe(400);
  });
});
