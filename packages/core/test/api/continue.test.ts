/**
 * `sessions.continue` (E02 story 4, criteria 4 and 7, and every API row of the plan's I/O
 * matrix) against the fake session host (`test/support/fake-host.mjs`) spawned by the real
 * launcher: the holder guard with fixture registry signals and a fake live host socket, the
 * transcript and root checks, the continued host's spec (mode, cwd, PWD), `continued_in_hub`,
 * and `sessions.sendMessage` on an asleep session. No `claude` runs here.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CommandRejected,
  type EventEnvelope,
  ProjectsRegisterAccepted,
  SessionsContinueAccepted,
  SessionsLaunchAccepted,
  Snapshot,
} from "@agent-hub/contract";
import { afterEach, describe, expect, it } from "vitest";
import type { HookEventName, HookMeta } from "../../src/providers/claude/hook-ingress/meta.ts";
import type { HistoryEntry } from "../../src/providers/claude/transcript/index.ts";
import { getHost } from "../../src/store/hosts.ts";
import { createTestApi, pairedDevice, type TestApi, type TestApiOptions } from "../support/api.ts";
import { type DeviceClient, newCommandId } from "../support/device-client.ts";
import { createSandbox, type Sandbox } from "../support/sandbox.ts";

const FAKE_HOST = fileURLToPath(new URL("../support/fake-host.mjs", import.meta.url));
/** A PID that is certainly not alive (above macOS's pid_max). */
const DEAD_PID = 99_999_999;

interface Ctx {
  api: TestApi;
  client: DeviceClient;
  sandbox: Sandbox;
  root: string;
  projectId: string;
  events: EventEnvelope[];
  servers: Server[];
}

const open: Ctx[] = [];

async function setup(options: TestApiOptions = {}): Promise<Ctx> {
  const sandbox = createSandbox("api-continue");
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
  const ctx = { api, client, sandbox, root, projectId, events, servers: [] };
  open.push(ctx);
  return ctx;
}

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
    for (const server of ctx.servers) server.close();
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

function rejection(answer: { status: number; body: unknown }) {
  return { status: answer.status, ...CommandRejected.parse(answer.body).error };
}

function continueSession(
  ctx: Ctx,
  sessionId: string,
  body: Record<string, unknown> = {},
  commandId = newCommandId(),
) {
  return ctx.client.command("sessions.continue", {
    commandId,
    sessionId,
    text: "Which word did I ask you to remember?",
    ...body,
  });
}

const stamp = () => ({ wall: Date.now(), mono: performance.now() });

function hook(
  ctx: Ctx,
  event: HookEventName,
  sessionId: string,
  cwd: string,
  pid: number | null,
  meta: Partial<HookMeta> = {},
) {
  ctx.api.apply({
    kind: "hook",
    event,
    meta: { session_id: sessionId, cwd, ...meta } as HookMeta,
    fields: [],
    pid,
    at: stamp(),
  });
}

function registry(ctx: Ctx, entries: Array<{ pid: number; sessionId: string }>) {
  ctx.api.apply({
    kind: "registry",
    entries: entries.map((entry) => ({ ...entry, ownerPid: process.pid })),
    swttch: "ok",
    at: stamp(),
  });
}

function historyEntry(sessionId: string, cwd: string): HistoryEntry {
  return {
    sessionId,
    title: "Earlier work",
    lastModified: Date.now() - 60_000,
    createdAt: Date.now() - 600_000,
    gitBranch: null,
    cwd,
  };
}

/** An asleep harness session (hooks from a process that is gone) whose transcript is listed. */
function asleepSession(ctx: Ctx, sessionId: string, cwd = ctx.root): void {
  hook(ctx, "SessionStart", sessionId, cwd, process.pid);
  hook(ctx, "SessionEnd", sessionId, cwd, process.pid, { reason: "other" });
  ctx.api.reader.set(cwd, [...(ctx.api.reader.byDir.get(cwd) ?? []), historyEntry(sessionId, cwd)]);
  expect(ctx.api.roster.wireSession(sessionId)).toMatchObject({ live: false, state: "asleep" });
}

/** What the fake host was started with. */
function startedWith(ctx: Ctx, sessionId: string) {
  return JSON.parse(
    readFileSync(join(ctx.api.hostHome.logs, `fake-${sessionId}.spec.json`), "utf8"),
  ) as { spec: Record<string, unknown>; cwd: string; pwd: string | null };
}

async function stop(ctx: Ctx, sessionId: string) {
  const answer = await ctx.client.command("sessions.stop", {
    commandId: newCommandId(),
    sessionId,
  });
  expect(answer.status).toBe(200);
  await until("asleep", () => ctx.api.roster.wireSession(sessionId)?.holder === "none");
  // Until its link closes the exiting host still counts as holding the session.
  await until("host gone", () => ctx.api.links.get(sessionId) === undefined);
}

/** A fake live host: something accepting connections on the session's socket path. */
async function liveSocket(ctx: Ctx, sessionId: string): Promise<void> {
  const server = createServer((socket) => socket.destroy());
  ctx.servers.push(server);
  await new Promise<void>((resolve) =>
    server.listen(join(ctx.api.hostHome.hosts, `${sessionId}.sock`), resolve),
  );
}

describe("host spec swttchHolder gate (FB-7)", { timeout: 30_000 }, () => {
  for (const [name, gate, expected] of [
    ["on", () => ({ registryDir: "/r/cli-registry" }), { registryDir: "/r/cli-registry" }],
    ["off", () => null, undefined],
  ] as const) {
    it(`gate ${name}: launch and continue specs ${expected ? "carry" : "lack"} swttchHolder`, async () => {
      const ctx = await setup({ swttchHolder: gate });
      const launched = await ctx.client.command("sessions.launch", {
        commandId: newCommandId(),
        projectId: ctx.projectId,
        prompt: "hello",
      });
      const launchedId = SessionsLaunchAccepted.parse(launched.body).result.sessionId;
      expect(startedWith(ctx, launchedId).spec.swttchHolder).toEqual(expected);

      const id = "11111111-2222-4333-8444-555555555555";
      asleepSession(ctx, id);
      const answer = await continueSession(ctx, id);
      expect(answer.status).toBe(200);
      expect(startedWith(ctx, id).spec.swttchHolder).toEqual(expected);
    });
  }
});

describe("sessions.continue takeOver (FB-7 part 2)", { timeout: 30_000 }, () => {
  const plugged = (ctx: Ctx, sessionId: string) => {
    hook(ctx, "SessionStart", sessionId, ctx.root, process.pid);
    registry(ctx, [{ pid: process.pid, sessionId }]);
    ctx.api.reader.set(ctx.root, [historyEntry(sessionId, ctx.root)]);
    expect(ctx.api.roster.wireSession(sessionId)).toMatchObject({ holder: "plugin", live: true });
  };

  it("releases first, then continues unchanged: holder host, same id, one host started", async () => {
    const id = "44444444-0000-4000-8000-000000000001";
    const calls: string[] = [];
    let ctx!: Ctx;
    ctx = await setup({
      takeOver: {
        inProgress: () => false,
        async run(sessionId) {
          calls.push(sessionId);
          // The plugin's CLI ended and its entry went: the process of the harness ends.
          hook(ctx, "SessionEnd", sessionId, ctx.root, process.pid, { reason: "other" });
          registry(ctx, []);
          return { ok: true };
        },
      },
    });
    plugged(ctx, id);
    // Without the option the same session is refused as today.
    expect(rejection(await continueSession(ctx, id))).toMatchObject({
      status: 409,
      code: "session_live",
      details: { holder: "plugin" },
    });
    expect(calls).toEqual([]);
    const answer = await continueSession(ctx, id, { takeOver: true });
    expect(answer.status).toBe(200);
    expect(SessionsContinueAccepted.parse(answer.body).result.session).toMatchObject({
      sessionId: id,
      holder: "host",
    });
    expect(calls).toEqual([id]);
    expect(hostPids(ctx.api)).toHaveLength(1);
  });

  it("starts no host when the take-over is refused: its rejection is returned as is", async () => {
    const id = "44444444-0000-4000-8000-000000000002";
    const ctx = await setup({
      takeOver: {
        inProgress: () => false,
        run: async () => ({
          ok: false,
          status: 409,
          code: "channel_busy",
          message: "A turn is running in the IDE.",
          details: { reason: "turn_running" },
        }),
      },
    });
    plugged(ctx, id);
    expect(rejection(await continueSession(ctx, id, { takeOver: true }))).toMatchObject({
      status: 409,
      code: "channel_busy",
      details: { reason: "turn_running" },
    });
    expect(hostPids(ctx.api)).toEqual([]);
    expect(ctx.api.roster.wireSession(id)).toMatchObject({ holder: "plugin", live: true });
  });

  it("refuses any continue of a session whose take-over runs: channel_busy take_over_in_progress", async () => {
    const id = "44444444-0000-4000-8000-000000000007";
    const ctx = await setup({
      takeOver: { inProgress: (sessionId) => sessionId === id, run: async () => ({ ok: true }) },
    });
    asleepSession(ctx, id);
    for (const body of [{}, { takeOver: true }]) {
      expect(rejection(await continueSession(ctx, id, body))).toMatchObject({
        status: 409,
        code: "channel_busy",
        details: { reason: "take_over_in_progress" },
      });
    }
    expect(hostPids(ctx.api)).toEqual([]);
  });

  it("without a take-over phase the option is unsupported (release_not_offered)", async () => {
    const id = "44444444-0000-4000-8000-000000000003";
    const ctx = await setup();
    plugged(ctx, id);
    expect(rejection(await continueSession(ctx, id, { takeOver: true }))).toMatchObject({
      status: 422,
      code: "unsupported",
      details: { reason: "release_not_offered" },
    });
    expect(hostPids(ctx.api)).toEqual([]);
  });

  it("is a no-op for sessions the plugin does not hold: asleep continues, host-held stays session_live", async () => {
    const calls: string[] = [];
    const ctx = await setup({
      takeOver: {
        inProgress: () => false,
        run: async (sessionId) => {
          calls.push(sessionId);
          return { ok: true };
        },
      },
    });
    const asleep = "44444444-0000-4000-8000-000000000004";
    asleepSession(ctx, asleep);
    expect((await continueSession(ctx, asleep, { takeOver: true })).status).toBe(200);
    const held = "44444444-0000-4000-8000-000000000005";
    asleepSession(ctx, held);
    await liveSocket(ctx, held);
    expect(rejection(await continueSession(ctx, held, { takeOver: true }))).toMatchObject({
      status: 409,
      code: "session_live",
      details: { holder: "host" },
    });
    const none = "44444444-0000-4000-8000-000000000006";
    hook(ctx, "SessionStart", none, ctx.root, process.pid);
    ctx.api.reader.set(ctx.root, [historyEntry(none, ctx.root)]);
    expect(rejection(await continueSession(ctx, none, { takeOver: true }))).toMatchObject({
      status: 409,
      code: "session_live",
      details: { holder: "none" },
    });
    expect(calls).toEqual([]);
  });
});

describe("sessions.continue", { timeout: 30_000 }, () => {
  it("continues an asleep hub session: same id, holder host, origin hub, a continue host row", async () => {
    const ctx = await setup();
    const launched = await ctx.client.command("sessions.launch", {
      commandId: newCommandId(),
      projectId: ctx.projectId,
      prompt: "Remember the word KIWI.",
      title: "Kiwi",
    });
    const { sessionId } = SessionsLaunchAccepted.parse(launched.body).result;
    await stop(ctx, sessionId);
    ctx.api.reader.set(ctx.root, [historyEntry(sessionId, ctx.root)]);

    // A message to an asleep session is not a continue (INV-6).
    const sent = await ctx.client.command("sessions.sendMessage", {
      commandId: newCommandId(),
      sessionId,
      text: "hello?",
    });
    expect(rejection(sent)).toMatchObject({ status: 409, code: "session_not_live" });

    const answer = await continueSession(ctx, sessionId);
    expect(answer.status).toBe(200);
    const result = SessionsContinueAccepted.parse(answer.body).result;
    expect(result.sessionId).toBe(sessionId);
    expect(result.session).toMatchObject({
      sessionId,
      origin: "hub",
      holder: "host",
      live: true,
      title: "Kiwi",
      warning: null,
      steer: { message: true, continue: false, stop: true },
    });
    expect(getHost(ctx.api.db, sessionId)).toMatchObject({ origin: "continue", endedAt: null });
    const { spec, cwd, pwd } = startedWith(ctx, sessionId);
    expect(spec).toMatchObject({
      mode: "continue",
      sessionId,
      cwd: ctx.root,
      projectRoot: ctx.root,
    });
    expect(spec).not.toHaveProperty("title");
    expect(spec).not.toHaveProperty("model");
    expect(cwd).toBe(ctx.root);
    expect(pwd).toBe(ctx.root);
    // The text never reaches the logs.
    expect(ctx.api.logLines.join("")).not.toContain("Which word");
    expect(ctx.api.logLines.join("")).not.toContain("KIWI");
  });

  it("starts the host in the session's recorded cwd below the root, keeping origin and title", async () => {
    const ctx = await setup();
    const sub = ctx.sandbox.dir("home/proj/pkg/inner");
    const id = "11111111-2222-4333-8444-555555555555";
    asleepSession(ctx, id, sub);
    const answer = await continueSession(ctx, id, { permissionMode: "plan" });
    expect(answer.status).toBe(200);
    expect(SessionsContinueAccepted.parse(answer.body).result.session).toMatchObject({
      sessionId: id,
      cwd: sub,
      relativeCwd: "pkg/inner",
      origin: "unknown",
      holder: "host",
    });
    const { spec, cwd, pwd } = startedWith(ctx, id);
    expect(spec).toMatchObject({
      mode: "continue",
      cwd: sub,
      projectRoot: ctx.root,
      permissionMode: "plan",
    });
    expect(cwd).toBe(sub);
    expect(pwd).toBe(sub);
  });

  it("continues a session known only from history: it enters the roster (session.added)", async () => {
    const ctx = await setup();
    const id = "22222222-2222-4333-8444-555555555555";
    ctx.api.reader.set(ctx.root, [historyEntry(id, ctx.root)]);
    expect(ctx.api.roster.entry(id)).toBeUndefined();
    const answer = await continueSession(ctx, id);
    expect(answer.status).toBe(200);
    expect(SessionsContinueAccepted.parse(answer.body).result.session).toMatchObject({
      sessionId: id,
      holder: "host",
      live: true,
    });
    const added = ctx.events.find(
      (e) =>
        e.type === "session.added" &&
        (e.data as { session: { sessionId: string } }).session.sessionId === id,
    );
    expect(added).toBeDefined();
    const snapshot = Snapshot.parse(
      (
        await ctx.client.http({
          method: "GET",
          url: "/api/v1/snapshot",
          token: ctx.client.token ?? "",
        })
      ).body,
    );
    expect(snapshot.sessions.map((s) => s.sessionId)).toContain(id);
  });

  it("refuses session_live with the holder and starts no host: live harness, registry entry, live socket", async () => {
    const ctx = await setup();
    const live = "33333333-0000-4000-8000-000000000001";
    hook(ctx, "SessionStart", live, ctx.root, process.pid);
    ctx.api.reader.set(ctx.root, [historyEntry(live, ctx.root)]);
    expect(rejection(await continueSession(ctx, live))).toMatchObject({
      status: 409,
      code: "session_live",
      details: { holder: "none" },
    });

    const listed = "33333333-0000-4000-8000-000000000002";
    asleepSession(ctx, listed);
    registry(ctx, [{ pid: DEAD_PID, sessionId: listed }]);
    expect(ctx.api.roster.wireSession(listed)?.steer.continue).toBe(false);
    expect(rejection(await continueSession(ctx, listed))).toMatchObject({
      status: 409,
      code: "session_live",
      details: { holder: "plugin" },
    });

    const socket = "33333333-0000-4000-8000-000000000003";
    asleepSession(ctx, socket);
    await liveSocket(ctx, socket);
    expect(rejection(await continueSession(ctx, socket))).toMatchObject({
      status: 409,
      code: "session_live",
      details: { holder: "host" },
    });

    expect(hostPids(ctx.api)).toEqual([]);
    expect(ctx.api.links.size).toBe(0);
    // The guard never removes another host's socket.
    expect(existsSync(join(ctx.api.hostHome.hosts, `${socket}.sock`))).toBe(true);
  });

  it("rescans the registry first (best effort): a fresh entry refuses, a failing rescan keeps the last signal", async () => {
    const ctx = await setup();
    const id = "44444444-0000-4000-8000-000000000001";
    asleepSession(ctx, id);
    let fail = false;
    ctx.api.launcher.setContinueSources({
      locate: (sessionId) => ctx.api.conversation.locate(sessionId),
      listSessions: (dir) => ctx.api.reader.listSessions(dir),
      rescanRegistry: async () => {
        if (fail) throw new Error("unreadable");
        registry(ctx, [{ pid: DEAD_PID, sessionId: id }]);
      },
    });
    expect(rejection(await continueSession(ctx, id))).toMatchObject({
      status: 409,
      details: { holder: "plugin" },
    });
    registry(ctx, []);
    fail = true;
    expect((await continueSession(ctx, id)).status).toBe(200);
  });

  it("lets exactly one of two concurrent continues start a host", async () => {
    const ctx = await setup();
    const id = "55555555-0000-4000-8000-000000000001";
    asleepSession(ctx, id);
    const answers = await Promise.all([continueSession(ctx, id), continueSession(ctx, id)]);
    const statuses = answers.map((a) => a.status).sort();
    expect(statuses).toEqual([200, 409]);
    const refused = answers.find((a) => a.status === 409);
    expect(rejection(refused as { status: number; body: unknown })).toMatchObject({
      code: "session_live",
      details: { holder: "host" },
    });
    expect(hostPids(ctx.api)).toHaveLength(1);
    // Once held, a further continue is refused from the roster.
    expect(rejection(await continueSession(ctx, id))).toMatchObject({
      status: 409,
      details: { holder: "host" },
    });
  });

  it("answers session_not_found for an unknown or malformed id, a cwd outside its root, or an id outside every root", async () => {
    const ctx = await setup();
    for (const id of ["99999999-0000-4000-8000-000000000000", "../etc", "a b", "x".repeat(129)]) {
      expect(rejection(await continueSession(ctx, id))).toMatchObject({
        status: 404,
        code: "session_not_found",
      });
    }
    // A history entry whose cwd lies outside the root is not this project's.
    const outside = "66666666-0000-4000-8000-000000000001";
    ctx.api.reader.set(ctx.root, [historyEntry(outside, "/private/tmp")]);
    expect(rejection(await continueSession(ctx, outside))).toMatchObject({
      status: 404,
      code: "session_not_found",
    });
    // A roster session whose recorded cwd is no longer under the root.
    const moved = "66666666-0000-4000-8000-000000000002";
    asleepSession(ctx, moved);
    const entry = ctx.api.roster.entry(moved);
    if (!entry) throw new Error("no session");
    entry.record.cwd = "/private/tmp/elsewhere";
    expect(rejection(await continueSession(ctx, moved))).toMatchObject({
      status: 404,
      code: "session_not_found",
    });
    expect(hostPids(ctx.api)).toEqual([]);
  });

  it("answers transcript_unavailable when the transcript is gone or the list cannot be read", async () => {
    const ctx = await setup();
    const id = "77777777-0000-4000-8000-000000000001";
    asleepSession(ctx, id);
    ctx.api.reader.set(ctx.root, []);
    expect(rejection(await continueSession(ctx, id))).toMatchObject({
      status: 404,
      code: "transcript_unavailable",
    });
    ctx.api.reader.failWith = new Error("sdk broke");
    expect(rejection(await continueSession(ctx, id))).toMatchObject({
      status: 404,
      code: "transcript_unavailable",
    });
    expect(hostPids(ctx.api)).toEqual([]);
  });

  it("marks a continued plugin-origin session continued_in_hub until its host exits", async () => {
    const ctx = await setup();
    const id = "88888888-0000-4000-8000-000000000001";
    hook(ctx, "SessionStart", id, ctx.root, process.pid);
    registry(ctx, [{ pid: process.pid, sessionId: id }]);
    expect(ctx.api.roster.wireSession(id)).toMatchObject({ origin: "plugin", holder: "plugin" });
    hook(ctx, "SessionEnd", id, ctx.root, process.pid, { reason: "other" });
    registry(ctx, []);
    ctx.api.reader.set(ctx.root, [historyEntry(id, ctx.root)]);

    const answer = await continueSession(ctx, id);
    expect(SessionsContinueAccepted.parse(answer.body).result.session).toMatchObject({
      origin: "plugin",
      holder: "host",
      warning: "continued_in_hub",
    });
    expect(
      ctx.events.some(
        (e) =>
          e.type === "session.updated" &&
          (e.data as { session: { warning: string | null } }).session.warning ===
            "continued_in_hub",
      ),
    ).toBe(true);
    await stop(ctx, id);
    expect(ctx.api.roster.wireSession(id)).toMatchObject({ warning: null, live: false });
    const row = ctx.api.db.prepare("SELECT warning FROM sessions WHERE session_id = ?").get(id);
    expect(row).toEqual({ warning: null });
  });

  it("fails with launch_failed like a launch, leaving the session asleep and no socket", async () => {
    const ctx = await setup();
    const id = "99999999-0000-4000-8000-000000000001";
    asleepSession(ctx, id);
    expect(rejection(await continueSession(ctx, id, { text: "[[die]]" }))).toMatchObject({
      status: 502,
      code: "launch_failed",
      details: { stage: "init" },
    });
    await until("host gone", () => hostPids(ctx.api).every((pid) => !alive(pid)));
    expect(readdirSync(ctx.api.hostHome.hosts)).toEqual([]);
    expect(ctx.api.roster.wireSession(id)).toMatchObject({
      live: false,
      holder: "none",
      steer: { continue: true },
    });
    // The reservation ended: a retry may start a host.
    expect((await continueSession(ctx, id)).status).toBe(200);
  });

  it("answers session_live (holder host), not launch_failed, when another host answers on the socket", async () => {
    // The spawned fake host's `ready` names another host PID (this test process).
    const ctx = await setup({
      hostEnv: { ...process.env, FAKE_HOST_READY_PID: String(process.pid) },
    });
    const id = "cccccccc-0000-4000-8000-000000000001";
    asleepSession(ctx, id);
    expect(rejection(await continueSession(ctx, id))).toMatchObject({
      status: 409,
      code: "session_live",
      details: { holder: "host" },
    });
    // Not our host: no `hosts` row of ours.
    expect(getHost(ctx.api.db, id)).toBeNull();
  });

  it("refuses at maxHosts and bypassPermissions without allowBypassLaunch", async () => {
    const ctx = await setup({ launcher: { maxHosts: 1 } });
    const first = "aaaaaaaa-0000-4000-8000-000000000001";
    const second = "aaaaaaaa-0000-4000-8000-000000000002";
    asleepSession(ctx, first);
    asleepSession(ctx, second);
    expect(
      rejection(await continueSession(ctx, first, { permissionMode: "bypassPermissions" })),
    ).toMatchObject({ status: 400, code: "bad_request" });
    expect((await continueSession(ctx, first)).status).toBe(200);
    expect(rejection(await continueSession(ctx, second))).toMatchObject({
      status: 409,
      code: "host_limit_reached",
    });
  });

  it("accepts a text up to the message limit (large body path) and refuses an empty one", async () => {
    const ctx = await setup();
    const id = "bbbbbbbb-0000-4000-8000-000000000001";
    asleepSession(ctx, id);
    expect((await continueSession(ctx, id, { text: "" })).status).toBe(400);
    expect((await continueSession(ctx, id, { text: "é".repeat(100_000) })).status).toBe(200);
  });
});

const PNG_BYTES = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000001000000010806000000" +
    "1f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a8f50000000049454e44ae426082",
  "hex",
);

async function stagedPng(ctx: Ctx, name: string) {
  return ctx.api.uploads.receive({
    deviceId: "dev_test",
    name,
    length: PNG_BYTES.length,
    sessionId: null,
    body: (async function* () {
      yield PNG_BYTES;
    })(),
  });
}

function firstMessage(ctx: Ctx, sessionId: string): { text: string; images?: unknown[] } {
  const path = join(ctx.api.hostHome.logs, `fake-${sessionId}.messages.jsonl`);
  return JSON.parse(readFileSync(path, "utf8").split("\n")[0] ?? "{}");
}

describe("sessions.continue with uploads (FB-62 S2)", { timeout: 30_000 }, () => {
  it("passes the session folder; composes the first message with its images and hash", async () => {
    const ctx = await setup();
    const id = "11111111-2222-4333-8444-666666666666";
    asleepSession(ctx, id);
    const png = await stagedPng(ctx, "c.png");
    const answer = await continueSession(ctx, id, { text: "see", attachments: [png.uploadId] });
    expect(answer.status).toBe(200);
    expect(startedWith(ctx, id).spec.additionalDirectories).toEqual([
      `${ctx.api.uploads.root}/${id}`,
    ]);
    const message = firstMessage(ctx, id);
    expect(message.text).toContain("see\n\n<hub-attachments");
    expect(message.images).toHaveLength(1);
    const row = ctx.api.uploads.get(png.uploadId);
    expect(row).toMatchObject({ sessionId: id });
    expect(row?.sentAt).not.toBeNull();
    const hashes = (
      ctx.api.db.prepare("SELECT prompt_sha256 FROM hub_messages").all() as Array<{
        prompt_sha256: string;
      }>
    ).map((r) => r.prompt_sha256);
    expect(hashes).toContain(createHash("sha256").update(message.text, "utf8").digest("hex"));
  });

  it("without attachments still passes the folder and sends the text unchanged", async () => {
    const ctx = await setup();
    const id = "11111111-2222-4333-8444-777777777777";
    asleepSession(ctx, id);
    expect((await continueSession(ctx, id, { text: "plain" })).status).toBe(200);
    expect(startedWith(ctx, id).spec.additionalDirectories).toEqual([
      `${ctx.api.uploads.root}/${id}`,
    ]);
    expect(firstMessage(ctx, id)).toEqual({ text: "plain" });
  });

  it("takeOver: a bad upload is refused before the plugin is released", async () => {
    const calls: string[] = [];
    const id = "44444444-0000-4000-8000-000000000009";
    const ctx = await setup({
      takeOver: {
        inProgress: () => false,
        async run(sessionId) {
          calls.push(sessionId);
          return { ok: true };
        },
      },
    });
    hook(ctx, "SessionStart", id, ctx.root, process.pid);
    registry(ctx, [{ pid: process.pid, sessionId: id }]);
    ctx.api.reader.set(ctx.root, [historyEntry(id, ctx.root)]);
    const answer = await continueSession(ctx, id, {
      takeOver: true,
      attachments: ["upl_01HZZZZZZZZZZZZZZZZZZZZZZZ"],
    });
    expect(rejection(answer)).toMatchObject({ status: 404, code: "upload_not_found" });
    expect(calls).toEqual([]);
  });

  it("takeOver with a good upload releases, then delivers the composed first message", async () => {
    const id = "44444444-0000-4000-8000-000000000010";
    let ctx!: Ctx;
    ctx = await setup({
      takeOver: {
        inProgress: () => false,
        async run(sessionId) {
          hook(ctx, "SessionEnd", sessionId, ctx.root, process.pid, { reason: "other" });
          registry(ctx, []);
          return { ok: true };
        },
      },
    });
    hook(ctx, "SessionStart", id, ctx.root, process.pid);
    registry(ctx, [{ pid: process.pid, sessionId: id }]);
    ctx.api.reader.set(ctx.root, [historyEntry(id, ctx.root)]);
    const png = await stagedPng(ctx, "t.png");
    const answer = await continueSession(ctx, id, { takeOver: true, attachments: [png.uploadId] });
    expect(answer.status).toBe(200);
    expect(startedWith(ctx, id).spec.additionalDirectories).toEqual([
      `${ctx.api.uploads.root}/${id}`,
    ]);
    expect(firstMessage(ctx, id).text).toContain("<hub-attachments");
  });
});
