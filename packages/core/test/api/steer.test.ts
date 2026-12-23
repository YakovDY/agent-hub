/**
 * `sessions.launch`, `sessions.sendMessage`, `sessions.interrupt`, `sessions.stop` (E02 story 2,
 * criteria 8, 9, 10 and every row of the plan's I/O matrix) against a fake session host
 * (`test/support/fake-host.mjs`) spawned by the real launcher. No `claude` runs here.
 */

import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CommandRejected,
  type EventEnvelope,
  ProjectsRegisterAccepted,
  SessionsInterruptAccepted,
  SessionsLaunchAccepted,
  SessionsSendMessageAccepted,
  SessionsStopAccepted,
  Snapshot,
} from "@agent-hub/contract";
import type { AgentRow } from "@agent-hub/provider-claude/agents-poller/row";
import { Launcher } from "@agent-hub/provider-claude/control/launcher";
import { afterEach, describe, expect, it } from "vitest";
import { applyV1Report } from "../../src/providers/runtime/test-support.ts";
import { createTestApi, pairedDevice, type TestApi, type TestApiOptions } from "../support/api.ts";
import { type DeviceClient, newCommandId } from "../support/device-client.ts";
import { createSandbox, type Sandbox } from "../support/sandbox.ts";

const FAKE_HOST = fileURLToPath(new URL("../support/fake-host.mjs", import.meta.url));

interface Ctx {
  api: TestApi;
  client: DeviceClient;
  sandbox: Sandbox;
  root: string;
  projectId: string;
  events: EventEnvelope[];
}

const open: Ctx[] = [];

async function setup(options: TestApiOptions = {}): Promise<Ctx> {
  const sandbox = createSandbox("api-steer");
  const api = await createTestApi({
    homeDir: sandbox.dir("home"),
    ...options,
    launcher: { sessionHostEntry: FAKE_HOST, launchTimeoutMs: 5000, ...options.launcher },
  });
  const client = await pairedDevice(api);
  const root = sandbox.dir("home/proj");
  const registered = await client.command("projects.register", {
    commandId: newCommandId(),
    path: root,
  });
  const projectId = ProjectsRegisterAccepted.parse(registered.body).result.project.projectId;
  const events: EventEnvelope[] = [];
  api.bus.subscribe((event) => events.push(event));
  const ctx = { api, client, sandbox, root, projectId, events };
  open.push(ctx);
  return ctx;
}

/** Host PIDs the launcher logged (to check and to clean up). */
function hostPids(api: TestApi): number[] {
  return api.logLines.flatMap((line) => {
    const parsed = JSON.parse(line) as { event?: string; hostPid?: number | null };
    return parsed.event === "host_spawned" && typeof parsed.hostPid === "number"
      ? [parsed.hostPid]
      : [];
  });
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

afterEach(async () => {
  for (const ctx of open.splice(0)) {
    for (const pid of hostPids(ctx.api)) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        // gone
      }
    }
    await ctx.api.close();
    ctx.sandbox.remove();
  }
});

async function until(what: string, check: () => boolean, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function launch(ctx: Ctx, body: Record<string, unknown> = {}, commandId = newCommandId()) {
  return ctx.client.command("sessions.launch", {
    commandId,
    projectId: ctx.projectId,
    prompt: "Hello there",
    ...body,
  });
}

async function launched(ctx: Ctx, body: Record<string, unknown> = {}) {
  const answer = await launch(ctx, body);
  expect(answer.status).toBe(200);
  return SessionsLaunchAccepted.parse(answer.body).result;
}

function rejection(answer: { status: number; body: unknown }) {
  return { status: answer.status, ...CommandRejected.parse(answer.body).error };
}

function poll(ctx: Ctx, rows: Array<Partial<AgentRow>>) {
  const now = Date.now();
  ctx.api.apply({
    kind: "poll",
    rows: rows.map((row) => ({
      cwd: ctx.root,
      kind: "interactive",
      startedAt: now - 60_000,
      pid: process.pid,
      status: "idle",
      ...row,
    })) as AgentRow[],
    startedAt: { wall: now, mono: performance.now() },
    endedAt: { wall: now, mono: performance.now() },
  });
}

describe("sessions.launch", { timeout: 30_000 }, () => {
  it("is accepted after ready and the first turn: origin hub, holder host, the title", async () => {
    const ctx = await setup();
    const { sessionId, session } = await launched(ctx, { title: "  Fix the build " });
    expect(session).toMatchObject({
      sessionId,
      projectId: ctx.projectId,
      title: "Fix the build",
      origin: "hub",
      holder: "host",
      live: true,
      cwd: ctx.root,
      steer: { message: true, continue: false, stop: true, reason: null },
      warning: null,
    });
    const added = ctx.events.find((e) => e.type === "session.added");
    expect(added?.data).toMatchObject({
      session: { sessionId, origin: "hub", holder: "host", live: true },
    });
    expect(ctx.api.hosts.get(sessionId)).toMatchObject({ origin: "launch" });
    const snapshot = Snapshot.parse(
      (
        await ctx.client.http({
          method: "GET",
          url: "/api/v1/snapshot",
          token: ctx.client.token ?? "",
        })
      ).body,
    );
    expect(snapshot.sessions.find((s) => s.sessionId === sessionId)?.steer.message).toBe(true);
    // The prompt never reaches the logs.
    expect(ctx.api.logLines.join("")).not.toContain("Hello there");
  });

  it("refuses an unknown project, bypassPermissions without allowBypassLaunch, and the host limit", async () => {
    const ctx = await setup({ launcher: { maxHosts: 1 } });
    expect(rejection(await launch(ctx, { projectId: "prj_nope" }))).toMatchObject({
      status: 404,
      code: "project_not_found",
    });
    expect(rejection(await launch(ctx, { permissionMode: "bypassPermissions" }))).toMatchObject({
      status: 400,
      code: "bad_request",
    });
    await launched(ctx);
    expect(rejection(await launch(ctx))).toMatchObject({
      status: 409,
      code: "host_limit_reached",
      details: { maxHosts: 1 },
    });
  });

  it("refuses an unsafe model name and an unknown effort level (FB-68)", async () => {
    const ctx = await setup();
    expect(rejection(await launch(ctx, { model: "a b; rm" }))).toMatchObject({
      status: 400,
      code: "bad_request",
    });
    expect((await launch(ctx, { effort: "extreme" })).status).toBe(400);
    await launched(ctx, { model: "opus[1m]", effort: "high" });
  });

  it("accepts bypassPermissions when config allows it", async () => {
    const ctx = await setup({ launcher: { allowBypassLaunch: true } });
    await launched(ctx, { permissionMode: "bypassPermissions" });
  });

  it.each([
    ["a claudeBin that does not exist", { claudeBin: "/nonexistent/claude" }, {}, "spawn"],
    ["a host that exits at once", {}, { model: "exit-at-once" }, "init"],
    ["a host whose agent dies before the first turn", {}, { prompt: "[[die]]" }, "init"],
    ["a host that never says ready", { launchTimeoutMs: 800 }, { model: "never-ready" }, "timeout"],
    [
      "a first turn that never starts",
      { launchTimeoutMs: 800 },
      { prompt: "[[silent]]" },
      "timeout",
    ],
    ["a host that refuses the first message", {}, { prompt: "[[busy]]" }, "init"],
  ])(
    "fails with launch_failed for %s, leaving no host or socket",
    async (_name, launcher, body, stage) => {
      const ctx = await setup({ launcher });
      const answer = await launch(ctx, body);
      expect(rejection(answer)).toMatchObject({
        status: 502,
        code: "launch_failed",
        details: { stage },
      });
      await until("hosts gone", () => hostPids(ctx.api).every((pid) => !alive(pid)));
      expect(readdirSync(ctx.api.hostHome.hosts)).toEqual([]);
      expect(ctx.api.links.size).toBe(0);
      // A session that reached ready is left asleep, never as a live hub session.
      for (const session of ctx.api.roster.rosterSessions(Date.now())) {
        expect(session).toMatchObject({ live: false, holder: "none" });
      }
    },
  );

  it("fails at init when ready names a cwd outside every root (no roster session), leaving nothing", async () => {
    const ctx = await setup();
    const answer = await launch(ctx, { model: "wrong-cwd" });
    expect(rejection(answer)).toMatchObject({
      status: 502,
      code: "launch_failed",
      details: { stage: "init" },
    });
    expect(hostPids(ctx.api)).toHaveLength(1);
    await until("host gone", () => hostPids(ctx.api).every((pid) => !alive(pid)));
    expect(readdirSync(ctx.api.hostHome.hosts)).toEqual([]);
    expect(ctx.api.links.size).toBe(0);
    expect(ctx.api.roster.size).toBe(0);
    expect(ctx.api.launcher.hostCount).toBe(0);
  });

  it("refuses a host socket path over 103 bytes at the spawn stage, starting no host", async () => {
    const ctx = await setup();
    const hosts = join(ctx.api.hostHome.dir, "h".repeat(80));
    mkdirSync(hosts);
    const launcher = new Launcher({
      db: ctx.api.db,
      roster: ctx.api.roster,
      links: ctx.api.links,
      log: ctx.api.log,
      config: {
        claudeBin: process.platform === "win32" ? process.execPath : "/bin/sh",
        maxHosts: 12,
        launchTimeoutMs: 5000,
        allowBypassLaunch: false,
        hostIdleStopMin: 60,
        sessionHostEntry: FAKE_HOST,
      },
      paths: { hosts, hostToken: ctx.api.hostHome.hostToken, logs: ctx.api.hostHome.logs },
      coreDev: false,
      onSignal: (signal) => ctx.api.apply(signal),
    });
    const outcome = await launcher.launch({ projectId: ctx.projectId, prompt: "Hi" });
    expect(outcome).toMatchObject({
      ok: false,
      status: 502,
      code: "launch_failed",
      details: { stage: "spawn" },
    });
    expect(hostPids(ctx.api)).toEqual([]);
    expect(readdirSync(hosts)).toEqual([]);
  });

  it.each([
    ["a ready that comes after the deadline", { model: "late-ready" }],
    ["a first-message ack that comes after the deadline", { prompt: "[[lateack]]" }],
  ])("bounds %s by launchTimeoutMs (stage timeout)", async (_name, body) => {
    const ctx = await setup({ launcher: { launchTimeoutMs: 700 } });
    const started = Date.now();
    const answer = await launch(ctx, body);
    const elapsed = Date.now() - started;
    expect(rejection(answer)).toMatchObject({
      status: 502,
      code: "launch_failed",
      details: { stage: "timeout" },
    });
    // The deadline plus cleanup (SIGTERM, at most a 2 s grace), never the 1.5 s late answer + more.
    expect(elapsed).toBeLessThan(700 + 2500);
    await until("hosts gone", () => hostPids(ctx.api).every((pid) => !alive(pid)));
    expect(readdirSync(ctx.api.hostHome.hosts)).toEqual([]);
  });

  it("counts each host once: from ready to the first turn, and while its link is down", async () => {
    const ctx = await setup({ launcher: { launchTimeoutMs: 1500 } });
    const pending = launch(ctx, { prompt: "[[silent]]" });
    await until("ready", () => ctx.api.links.size === 1);
    // The link exists and the launch is still in flight: one host, not two.
    expect(ctx.api.launcher.hostCount).toBe(1);
    expect(rejection(await pending)).toMatchObject({ details: { stage: "timeout" } });
    expect(ctx.api.launcher.hostCount).toBe(0);

    const { sessionId } = await launched(ctx);
    expect(ctx.api.launcher.hostCount).toBe(1);
    // The link drops with the host alive: the host still counts.
    ctx.api.links.get(sessionId)?.close();
    ctx.api.apply({
      kind: "host",
      sessionId,
      frame: { t: "link_lost", hostAlive: true },
      at: { wall: Date.now(), mono: performance.now() },
    });
    expect(ctx.api.links.size).toBe(0);
    expect(ctx.api.launcher.hostCount).toBe(1);
  });

  it("is idempotent: a repeat during and after the first returns the first result, one host", async () => {
    const ctx = await setup();
    const commandId = newCommandId();
    const [a, b] = await Promise.all([launch(ctx, {}, commandId), launch(ctx, {}, commandId)]);
    expect(a.body).toEqual(b.body);
    const again = await launch(ctx, {}, commandId);
    expect(again.body).toEqual(a.body);
    expect(hostPids(ctx.api)).toHaveLength(1);
    expect(ctx.api.links.size).toBe(1);
    expect(rejection(await launch(ctx, { prompt: "other" }, commandId))).toMatchObject({
      status: 409,
      code: "command_id_reused",
    });
  });
});

describe("sessions.sendMessage / interrupt / stop", { timeout: 30_000 }, () => {
  it("sends to the host: delivery host and a msg_ id; repeats are idempotent", async () => {
    const ctx = await setup();
    const { sessionId } = await launched(ctx);
    const commandId = newCommandId();
    const body = { commandId, sessionId, text: "Next please" };
    const first = await ctx.client.command("sessions.sendMessage", body);
    expect(first.status).toBe(200);
    const result = SessionsSendMessageAccepted.parse(first.body).result;
    expect(result).toMatchObject({ delivery: "host" });
    expect(result.messageId).toMatch(/^msg_[0-9A-HJKMNP-TV-Z]{26}$/);
    const second = await ctx.client.command("sessions.sendMessage", body);
    expect(second.body).toEqual(first.body);
    const messages = ctx.api.logLines.filter(
      (line) => line.includes('"event":"host_command"') && line.includes('"t":"message"'),
    );
    expect(messages).toHaveLength(2); // the launch prompt and one message
    expect(ctx.api.logLines.join("")).not.toContain("Next please");
  });

  it("FB-26: a message sent from the hub marks the session's last update seen (session.updated)", async () => {
    const ctx = await setup();
    const { sessionId } = await launched(ctx);
    const record = ctx.api.roster.entry(sessionId)?.record;
    if (!record) throw new Error("no session");
    record.lastTurnEndAt = Date.now();
    expect(ctx.api.roster.wireSession(sessionId)?.unseenTurnEndAt).not.toBeNull();
    ctx.events.length = 0;
    const sent = await ctx.client.command("sessions.sendMessage", {
      commandId: newCommandId(),
      sessionId,
      text: "Looks good",
    });
    expect(sent.status).toBe(200);
    expect(ctx.api.roster.wireSession(sessionId)?.unseenTurnEndAt).toBeNull();
    expect(ctx.events.some((e) => e.type === "session.updated")).toBe(true);
  });

  it("maps a refused message to channel_busy and an unanswered one to channel_failed", async () => {
    const ctx = await setup({ hostCommandTimeoutMs: 400 });
    const { sessionId } = await launched(ctx);
    const send = (text: string) =>
      ctx.client.command("sessions.sendMessage", { commandId: newCommandId(), sessionId, text });
    expect(rejection(await send("[[busy]]"))).toMatchObject({ status: 409, code: "channel_busy" });
    expect(rejection(await send("[[noack]]"))).toMatchObject({
      status: 502,
      code: "channel_failed",
    });
    // Link down (closed without a signal): channel_failed too.
    ctx.api.links.get(sessionId)?.close();
    expect(rejection(await send("hi"))).toMatchObject({ status: 502, code: "channel_failed" });
  });

  it("refuses sessions without a channel per the router table", async () => {
    const ctx = await setup();
    const send = (sessionId: string) =>
      ctx.client.command("sessions.sendMessage", {
        commandId: newCommandId(),
        sessionId,
        text: "hi",
      });
    const interrupt = (sessionId: string) =>
      ctx.client.command("sessions.interrupt", { commandId: newCommandId(), sessionId });
    expect(rejection(await send("nope"))).toMatchObject({ status: 404, code: "session_not_found" });

    poll(ctx, [
      { sessionId: "term-1", pid: process.pid },
      { sessionId: "bg-1", kind: "background", pid: process.pid },
    ]);
    expect(rejection(await send("term-1"))).toMatchObject({
      status: 422,
      code: "unsupported",
      details: { reason: "terminal_session" },
    });
    expect(rejection(await interrupt("term-1"))).toMatchObject({
      status: 422,
      details: { reason: "terminal_session" },
    });
    expect(rejection(await send("bg-1"))).toMatchObject({
      status: 422,
      details: { reason: "background_session" },
    });

    ctx.api.apply({
      kind: "registry",
      entries: [{ pid: process.pid, sessionId: "term-1", ownerPid: process.pid }],
      swttch: "ok",
      at: { wall: Date.now(), mono: performance.now() },
    });
    expect(rejection(await send("term-1"))).toMatchObject({
      status: 422,
      details: { reason: "plugin_route_missing" },
    });

    ctx.api.apply({
      kind: "hook",
      event: "SessionEnd",
      meta: { session_id: "bg-1", cwd: ctx.root, reason: "other" },
      fields: [],
      pid: process.pid,
      at: { wall: Date.now(), mono: performance.now() },
    });
    expect(rejection(await send("bg-1"))).toMatchObject({ status: 409, code: "session_not_live" });
    expect(rejection(await interrupt("bg-1"))).toMatchObject({
      status: 409,
      code: "session_not_live",
    });
    const stop = await ctx.client.command("sessions.stop", {
      commandId: newCommandId(),
      sessionId: "bg-1",
    });
    expect(rejection(stop)).toMatchObject({ status: 409, code: "not_hub_held" });

    const steer = Object.fromEntries(
      ctx.api.roster.rosterSessions(Date.now()).map((s) => [s.sessionId, s.steer.reason]),
    );
    expect(steer).toEqual({ "term-1": "plugin_route_missing", "bg-1": "not_live" });
  });

  it("refuses a command to a watch-only provider session", async () => {
    const ctx = await setup();
    const now = { wall: ctx.api.clock.now, mono: ctx.api.clock.now };
    applyV1Report(
      ctx.api.roster,
      "demo",
      {
        type: "session",
        sessionId: "s1",
        cwd: ctx.root,
        state: "idle",
        title: null,
        pid: null,
        waitingFor: null,
        tool: null,
      },
      now,
    );
    expect(
      rejection(
        await ctx.client.command("sessions.sendMessage", {
          commandId: newCommandId(),
          sessionId: "demo:s1",
          text: "hi",
        }),
      ),
    ).toMatchObject({
      status: 422,
      details: { reason: "watch_only" },
    });
  });

  it("interrupts a working host session; an idle one is session_not_working", async () => {
    const ctx = await setup();
    const { sessionId } = await launched(ctx);
    await until("idle", () => ctx.api.roster.wireSession(sessionId)?.state === "idle");
    const interrupt = () =>
      ctx.client.command("sessions.interrupt", { commandId: newCommandId(), sessionId });
    expect(rejection(await interrupt())).toMatchObject({
      status: 409,
      code: "session_not_working",
    });

    await ctx.client.command("sessions.sendMessage", {
      commandId: newCommandId(),
      sessionId,
      text: "[[long]]",
    });
    await until("working", () => ctx.api.roster.wireSession(sessionId)?.state === "working");
    expect(ctx.api.roster.wireSession(sessionId)?.steer.interrupt).toBe(true);
    const answer = await interrupt();
    expect(SessionsInterruptAccepted.parse(answer.body).result).toEqual({
      delivery: "host",
      messageId: null,
    });
    await until(
      "idle after interrupt",
      () => ctx.api.roster.wireSession(sessionId)?.state === "idle",
    );
    // The hub's own interrupt ends the turn `error_during_execution`: no error mark (A2).
    expect(ctx.api.roster.wireSession(sessionId)).toMatchObject({ alert: null, alertAt: null });
  });

  it("stops a hub-held session: asleep, continue offered, host row ended, socket gone", async () => {
    const ctx = await setup();
    const { sessionId } = await launched(ctx);
    const answer = await ctx.client.command("sessions.stop", {
      commandId: newCommandId(),
      sessionId,
    });
    expect(SessionsStopAccepted.parse(answer.body).result).toEqual({});
    await until("asleep", () => ctx.api.roster.wireSession(sessionId)?.state === "asleep");
    expect(ctx.api.roster.wireSession(sessionId)).toMatchObject({
      live: false,
      holder: "none",
      steer: { continue: true, stop: false, reason: "not_live" },
    });
    expect(ctx.api.hosts.get(sessionId)).toBeNull();
    expect(ctx.api.logLines.join("")).toMatch(/host_record_ended[^\n]*stop_command/);
    await until("host gone", () => hostPids(ctx.api).every((pid) => !alive(pid)));
    expect(existsSync(`${ctx.api.hostHome.hosts}/${sessionId}.sock`)).toBe(false);
    const again = await ctx.client.command("sessions.stop", {
      commandId: newCommandId(),
      sessionId,
    });
    expect(rejection(again)).toMatchObject({ status: 409, code: "not_hub_held" });
  });

  it("a host killed under the core makes the session asleep (link lost, host gone)", async () => {
    const ctx = await setup();
    const { sessionId } = await launched(ctx);
    const [pid] = hostPids(ctx.api);
    process.kill(-(pid as number), "SIGKILL");
    await until("asleep", () => ctx.api.roster.wireSession(sessionId)?.state === "asleep");
    expect(ctx.api.roster.wireSession(sessionId)).toMatchObject({ holder: "none", live: false });
  });

  it("maps a failed host ack (sdk_error) to 502 channel_failed for message, interrupt and stop", async () => {
    const ctx = await setup();
    const { sessionId } = await launched(ctx);
    await until("idle", () => ctx.api.roster.wireSession(sessionId)?.state === "idle");
    const send = (text: string) =>
      ctx.client.command("sessions.sendMessage", { commandId: newCommandId(), sessionId, text });
    expect(rejection(await send("[[sdkerror]]"))).toMatchObject({
      status: 502,
      code: "channel_failed",
    });
    expect((await send("[[fail-interrupt]] [[fail-stop]]")).status).toBe(200);
    await until("working", () => ctx.api.roster.wireSession(sessionId)?.state === "working");
    const interrupt = await ctx.client.command("sessions.interrupt", {
      commandId: newCommandId(),
      sessionId,
    });
    expect(rejection(interrupt)).toMatchObject({ status: 502, code: "channel_failed" });
    const stop = await ctx.client.command("sessions.stop", {
      commandId: newCommandId(),
      sessionId,
    });
    expect(rejection(stop)).toMatchObject({ status: 502, code: "channel_failed" });
  });

  it("accepts 100 000-character multi-byte texts but no body over 512 KiB; other routes keep 64 KiB", async () => {
    const ctx = await setup();
    const long = "é".repeat(100_000); // 200 000 bytes of UTF-8
    const { sessionId } = await launched(ctx, { prompt: long });
    await until("idle", () => ctx.api.roster.wireSession(sessionId)?.state === "idle");
    const sent = await ctx.client.command("sessions.sendMessage", {
      commandId: newCommandId(),
      sessionId,
      text: long,
    });
    expect(sent.status).toBe(200);
    const pad = "x".repeat(600 * 1024);
    for (const [name, body] of [
      ["sessions.sendMessage", { sessionId, text: "hi", pad }],
      ["sessions.launch", { projectId: ctx.projectId, prompt: "hi", pad }],
    ] as const) {
      const answer = await ctx.client.command(name, { commandId: newCommandId(), ...body });
      expect(answer.status).toBe(400);
      expect((answer.body as { error: { code: string } }).error.code).toBe("bad_request");
    }
    const other = await ctx.client.command("projects.register", {
      commandId: newCommandId(),
      path: ctx.root,
      pad: "x".repeat(70 * 1024),
    });
    expect(other.status).toBe(400);
    expect((other.body as { error: { code: string } }).error.code).toBe("bad_request");
  });

  it("requires a paired-device token", async () => {
    const ctx = await setup();
    for (const name of [
      "sessions.launch",
      "sessions.sendMessage",
      "sessions.interrupt",
      "sessions.stop",
    ]) {
      const answer = await ctx.client.command(
        name,
        { commandId: newCommandId(), sessionId: "x" },
        null,
      );
      expect(answer.status).toBe(401);
    }
  });

  it("a model switch whose effort frame fails is recorded and rejected as an effort failure was", async () => {
    const ctx = await setup({
      hostEnv: { ...process.env, FAKE_HOST_VERSION: "0.3.0", FAKE_HOST_NO_EFFORT: "1" },
    });
    const { sessionId } = await launched(ctx);
    const answer = await ctx.client.command("sessions.setModel", {
      commandId: newCommandId(),
      sessionId,
      model: "alpha",
      effort: "high",
    });
    const refused = rejection(answer);
    expect(refused).toMatchObject({
      status: 409,
      code: "channel_busy",
      message: "The session host is not accepting commands.",
    });
    expect(refused.details ?? {}).not.toHaveProperty("applied");
    expect(ctx.api.roster.wireSession(sessionId)?.model?.value).toBe("alpha");
  });
});

describe("sessions.setPermissionMode (FB-110, hub sessions)", { timeout: 30_000 }, () => {
  const setMode = (ctx: Ctx, sessionId: string, mode: string) =>
    ctx.client.command("sessions.setPermissionMode", {
      commandId: newCommandId(),
      sessionId,
      mode,
    });

  it("shows the launch mode, switches through the host and answers the applied mode", async () => {
    const ctx = await setup({ hostEnv: { ...process.env, FAKE_HOST_VERSION: "0.6.0" } });
    const { sessionId, session } = await launched(ctx, { permissionMode: "default" });
    expect(session.permissionMode).toBe("default");
    expect(session.steer).toMatchObject({ permissionMode: true, permissionModeReason: null });
    const answer = await setMode(ctx, sessionId, "plan");
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({
      result: { permissionMode: "plan", session: { permissionMode: "plan" } },
    });
  });

  it("keeps the mode when the host refuses, and refuses bypass in a session without it", async () => {
    const ctx = await setup({ hostEnv: { ...process.env, FAKE_HOST_VERSION: "0.6.0" } });
    const { sessionId } = await launched(ctx, { permissionMode: "default" });
    expect(rejection(await setMode(ctx, sessionId, "auto"))).toMatchObject({
      status: 400,
      code: "bad_request",
    });
    expect(rejection(await setMode(ctx, sessionId, "bypassPermissions"))).toMatchObject({
      status: 400,
      code: "bad_request",
    });
    expect(ctx.api.roster.wireSession(sessionId)?.permissionMode).toBe("default");
  });
});
