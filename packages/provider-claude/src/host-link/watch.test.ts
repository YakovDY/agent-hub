/**
 * The host watcher against in-process fake hosts that record every frame they receive (E02
 * story 3, criteria 2, 4, 5 and 8): the reconcile links every host within its budget with
 * nothing but `hello`, `ready.pending` shows `waiting`; a dropped link with the host alive only
 * makes `steer` say `host_unreachable` and relinks within about 1 s once the host listens
 * again; a drop followed by the host's death closes the row (`link_lost`); stale sockets go
 * after two refusals when no host process is alive; vanished hosts end their sessions; a wake
 * re-reads hosts whose frames were lost.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { Membership } from "@agent-hub/core/internal/domain/membership";
import { createLogger } from "@agent-hub/core/internal/log";
import type { PermissionRequestFrame, ReadyFrame } from "@agent-hub/session-host/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  claudeRoster,
  type ClaudeRoster as Roster,
} from "../../../core/test/support/claude-roster.ts";
import type { HostSignal } from "../signals.ts";
import { HostLinks } from "./link.ts";
import { HostWatcher, type OpenHost, parseHostProcesses } from "./watch.ts";

const ROOT = "/w/a";
const T = "2026-12-02T10:00:00.000Z";
const ids = [
  "0b5f6c2e-1111-4111-8111-111111111111",
  "1c6a7d3f-2222-4222-8222-222222222222",
  "2d7b8e40-3333-4333-8333-333333333333",
] as const;
const [S1, S2, S3] = ids;

type Frame = Record<string, unknown> & { t: string };

/** One session host stand-in: serves `ready` to a hello, one connection at a time. */
class FakeHost {
  readonly sessionId: string;
  readonly path: string;
  /** Frames received, per connection (index = connection number). */
  readonly connections: Frame[][] = [];
  state: ReadyFrame["state"] = "idle";
  pending: PermissionRequestFrame[] = [];
  pid: number = process.pid;
  /** Ms the slot stays taken after the core closes (busy window on a wake re-read). */
  releaseDelayMs = 0;
  /** Ms the first connection's `ready` is held back (a host slow to answer after a restart). */
  firstHelloDelayMs = 0;
  /** The cwd `ready` names (outside every root: a session the roster refuses). */
  cwd = ROOT;
  private server: Server | null = null;
  private core: Socket | null = null;

  constructor(dir: string, sessionId: string) {
    this.sessionId = sessionId;
    this.path = join(dir, `${sessionId}.sock`);
  }

  listen(): Promise<void> {
    const server = createServer((socket) => this.accept(socket));
    this.server = server;
    return new Promise((resolve) => server.listen(this.path, () => resolve()));
  }

  /** Stops listening (the file goes with it) and drops the core. */
  async close(): Promise<void> {
    this.drop();
    const server = this.server;
    this.server = null;
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  /** Drops the core's connection; the host keeps listening. */
  drop(): void {
    this.core?.destroy();
  }

  /** Acks every command the current core sent (the host answers late). */
  ackAll(): void {
    for (const frame of this.connections.at(-1) ?? []) {
      if (typeof frame.id === "string") {
        this.core?.write(
          `${JSON.stringify({ t: "ack", id: frame.id, ok: true, code: null, detail: null })}\n`,
        );
      }
    }
  }

  /** Every frame the core sent, all connections. */
  frames(): Frame[] {
    return this.connections.flat();
  }

  private accept(socket: Socket): void {
    socket.on("error", () => {});
    if (this.core !== null) {
      socket.resume();
      socket.end(`${JSON.stringify({ t: "error", code: "busy" })}\n`);
      return;
    }
    this.core = socket;
    const received: Frame[] = [];
    this.connections.push(received);
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += String(chunk);
      for (let i = buffer.indexOf("\n"); i >= 0; i = buffer.indexOf("\n")) {
        const frame = JSON.parse(buffer.slice(0, i)) as Frame;
        buffer = buffer.slice(i + 1);
        received.push(frame);
        if (frame.t === "hello") {
          const answer = () => {
            if (!socket.destroyed) socket.write(`${JSON.stringify(this.ready())}\n`);
          };
          if (this.connections.length === 1 && this.firstHelloDelayMs > 0) {
            setTimeout(answer, this.firstHelloDelayMs);
          } else answer();
        }
      }
    });
    socket.on("close", () => {
      const free = () => {
        if (this.core === socket) this.core = null;
      };
      if (this.releaseDelayMs > 0) setTimeout(free, this.releaseDelayMs);
      else free();
    });
  }

  private ready(): ReadyFrame {
    return {
      t: "ready",
      v: 1,
      hostVersion: "fake",
      sessionId: this.sessionId,
      pid: this.pid,
      claudePid: null,
      projectRoot: ROOT,
      cwd: this.cwd,
      origin: "launch",
      startedAt: T,
      state: this.state,
      waitingFor: this.state === "waiting" ? "permission_prompt" : null,
      permissionMode: null,
      model: null,
      pending: this.pending,
      lastTurn: null,
    };
  }
}

function request(): PermissionRequestFrame {
  return {
    t: "permission.request",
    requestId: "req_1",
    toolUseId: "toolu_1",
    toolName: "Bash",
    agentId: null,
    inputPreview: "{}",
    input: {},
    suggestions: null,
    decisionReason: null,
    at: T,
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what: string, check: () => boolean, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await sleep(10);
  }
}

/** A process that is alive until killed (a host PID the test controls). */
function sleeper(): ChildProcess {
  return spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
}

/** A socket file nobody listens on: a child listens and is killed with SIGKILL. */
async function staleSocket(path: string): Promise<void> {
  const child = spawn(
    process.execPath,
    [
      "-e",
      `require("node:net").createServer().listen(${JSON.stringify(path)}, () => console.log("up"))`,
    ],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  await new Promise<void>((resolve) => child.stdout?.once("data", () => resolve()));
  child.kill("SIGKILL");
  await new Promise((resolve) => child.once("exit", resolve));
}

let dir = "";
const fakes: FakeHost[] = [];
const children: ChildProcess[] = [];
const cleanup: Array<() => void> = [];

beforeEach(() => {
  dir = mkdtempSync("/tmp/ah-w-");
});

afterEach(async () => {
  for (const fn of cleanup.splice(0)) fn();
  for (const fake of fakes.splice(0)) await fake.close();
  for (const child of children.splice(0)) child.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true });
});

function harness(
  options: {
    openHosts?: OpenHost[];
    processes?: Set<string> | null;
    launching?: Set<string>;
    rescanMs?: number;
    /** Runs while the stale rule awaits `ps` (a launch or continue may start then). */
    duringPs?: () => void;
    /** Extra watcher options (X7: identity, start time, platform). */
    extra?: Partial<ConstructorParameters<typeof HostWatcher>[0]>;
  } = {},
) {
  const log = createLogger({ dir: null, stderr: () => {} });
  const roster = claudeRoster({
    roots: () => [{ projectId: "prj_A", rootPath: ROOT }],
    isAlive: () => true,
    hookGraceMs: 1000,
    rosterWindowMs: 48 * 3_600_000,
    membership: new Membership({ realpath: (path) => path }),
  });
  const signals: HostSignal[] = [];
  const ended: Array<{ sessionId: string; reason: string }> = [];
  const apply = (signal: HostSignal) => {
    signals.push(signal);
    roster.apply(signal);
  };
  const open = options.openHosts ?? [];
  const links = new HostLinks({
    token: "tok",
    coreEpoch: "ep_test",
    commandTimeoutMs: 1000,
    log,
    onSignal: apply,
    onEnded: (sessionId, reason) => ended.push({ sessionId, reason }),
    timings: { aliveRecheckMs: 10 },
  });
  const watcher = new HostWatcher({
    hostsDir: dir,
    links,
    onSignal: apply,
    endHost: (sessionId, reason) => {
      ended.push({ sessionId, reason });
      const index = open.findIndex((row) => row.sessionId === sessionId);
      if (index >= 0) open.splice(index, 1);
    },
    openHosts: () => [...open],
    isLaunching: (sessionId) => options.launching?.has(sessionId) ?? false,
    known: (sessionId) => roster.entry(sessionId) !== undefined,
    hostProcesses: async () => {
      options.duringPs?.();
      return options.processes === undefined ? new Set() : (options.processes ?? null);
    },
    watchDir: false,
    ...options.extra,
    ...(options.rescanMs !== undefined ? { timings: { rescanMs: options.rescanMs } } : {}),
    log,
  });
  cleanup.push(() => {
    watcher.stop();
    links.closeAll();
  });
  return {
    roster,
    links,
    watcher,
    signals,
    ended,
    wire: (sessionId: string) => roster.wireSession(sessionId),
  };
}

/** Loads a live session held by a host that is not linked (as after a core restart). */
function loadHeld(roster: Roster, sessionId: string, hostPid: number): void {
  const now = Date.now();
  roster.load(
    [
      {
        sessionId,
        projectId: "prj_A",
        cwd: ROOT,
        relativeCwd: "",
        title: null,
        origin: "hub",
        kind: null,
        state: "working",
        stateSince: 0,
        waitingFor: null,
        activityKind: "working",
        activitySince: 0,
        currentTool: null,
        live: true,
        pid: null,
        backgroundId: null,
        provider: "claude",
        backgroundState: null,
        holder: "host",
        endReason: null,
        alert: null,
        alertAt: null,
        lastTurnEndAt: null,
        seenTurnEndAt: null,
        prompted: true,
        warning: null,
        removedAt: null,
        firstSeenAt: now,
        startedAt: null,
        lastActivityAt: now,
        lastHookAt: null,
        updatedAt: now,
      },
    ],
    now,
    [{ sessionId, hostPid, claudePid: null }],
  );
}

async function fake(sessionId: string, setup?: (host: FakeHost) => void): Promise<FakeHost> {
  const host = new FakeHost(dir, sessionId);
  setup?.(host);
  fakes.push(host);
  await host.listen();
  return host;
}

describe("host watcher", { timeout: 20_000 }, () => {
  it("reconcile(start) links every host within the budget, pending → waiting, only hello sent", async () => {
    const hosts = [
      await fake(S1),
      await fake(S2, (h) => {
        h.state = "working";
      }),
      await fake(S3, (h) => {
        h.state = "waiting";
        h.pending = [request()];
      }),
    ];
    const h = harness();
    const started = Date.now();
    await h.watcher.reconcileHosts("start", 5000);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(h.links.size).toBe(3);
    expect(h.wire(S1)).toMatchObject({ live: true, holder: "host", origin: "hub", state: "idle" });
    expect(h.wire(S2)).toMatchObject({ holder: "host", state: "working" });
    expect(h.wire(S3)).toMatchObject({
      holder: "host",
      state: "waiting",
      waitingFor: "permission_prompt",
      steer: { message: true, interrupt: true, reason: null },
    });
    for (const host of hosts) {
      expect(host.connections).toHaveLength(1);
      expect(host.frames().map((f) => f.t)).toEqual(["hello"]);
      expect(host.frames()[0]).toMatchObject({ v: 1, token: "tok", coreEpoch: "ep_test" });
    }
  });

  it("skips a socket whose launch is in flight", async () => {
    const host = await fake(S1);
    const h = harness({ launching: new Set([S1]) });
    await h.watcher.reconcileHosts("start", 5000);
    expect(h.links.size).toBe(0);
    expect(host.connections).toHaveLength(0);
  });

  it("HL5: a dropped link with the host alive changes only steer, retries every 1 s and relinks", async () => {
    const host = await fake(S1, (h) => {
      h.state = "working";
    });
    const h = harness();
    await h.watcher.reconcileHosts("start", 5000);
    const before = h.wire(S1);
    expect(before).toMatchObject({ holder: "host", state: "working", steer: { message: true } });

    // The host stops listening and drops the core; it stays alive (pid = this process).
    await host.close();
    await until("link lost", () => h.signals.some((s) => s.frame.t === "link_lost"));
    expect(h.signals.at(-1)?.frame).toEqual({ t: "link_lost", hostAlive: true });
    const lost = h.wire(S1);
    expect(lost).toMatchObject({
      live: true,
      holder: "host",
      state: "working",
      steer: { message: false, interrupt: false, stop: false, reason: "host_unreachable" },
    });
    expect({ ...lost, steer: before?.steer, updatedAt: before?.updatedAt }).toEqual(before);
    expect(h.watcher.retrying(S1)).toBe(true);

    await sleep(1500);
    await host.listen();
    const listened = Date.now();
    await until("relinked", () => h.links.get(S1) !== undefined, 3000);
    expect(Date.now() - listened).toBeLessThan(1300);
    expect(h.wire(S1)).toMatchObject({ holder: "host", steer: { message: true, reason: null } });
    expect(h.watcher.retrying(S1)).toBe(false);
    expect(host.frames().map((f) => f.t)).toEqual(["hello", "hello"]);
    expect(h.ended).toEqual([]);
  });

  it("a link drop followed by the host's death ends the session (HL4) and closes the row link_lost", async () => {
    const pidHolder = sleeper();
    children.push(pidHolder);
    const host = await fake(S1, (h) => {
      h.pid = pidHolder.pid as number;
    });
    const h = harness({ openHosts: [{ sessionId: S1, hostPid: pidHolder.pid as number }] });
    await h.watcher.reconcileHosts("start", 5000);
    expect(h.wire(S1)).toMatchObject({ holder: "host", live: true });

    await host.close();
    await until("retrying", () => h.watcher.retrying(S1));
    pidHolder.kill("SIGKILL");
    await until("ended", () => h.ended.length > 0, 3000);
    expect(h.ended).toEqual([{ sessionId: S1, reason: "link_lost" }]);
    expect(h.wire(S1)).toMatchObject({ holder: "none", live: false, state: "asleep" });
    expect(h.watcher.retrying(S1)).toBe(false);
  });

  it("a stale socket is unlinked after two refusals with no host process; the session goes asleep", async () => {
    const path = join(dir, `${S1}.sock`);
    await staleSocket(path);
    expect(existsSync(path)).toBe(true);
    const h = harness({ openHosts: [{ sessionId: S1, hostPid: 2 ** 22 }] });
    // A session the roster holds through a host that is gone (loaded after a restart).
    loadHeld(h.roster, S1, 2 ** 22);
    expect(h.wire(S1)).toMatchObject({ holder: "host", live: true });
    await h.watcher.scan();
    expect(existsSync(path)).toBe(true);
    await until("unlinked", () => !existsSync(path), 3000);
    expect(h.ended).toContainEqual({ sessionId: S1, reason: "stale_socket" });
    expect(h.signals.at(-1)?.frame).toEqual({ t: "link_lost", hostAlive: false });
    expect(h.wire(S1)).toMatchObject({ live: false, holder: "none", state: "asleep" });
  });

  it("leaves the socket and the session alone when a continue starts during the stale check's ps", async () => {
    const path = join(dir, `${S1}.sock`);
    await staleSocket(path);
    const launching = new Set<string>();
    const h = harness({
      openHosts: [{ sessionId: S1, hostPid: 2 ** 22 }],
      launching,
      // The continue reserves the same session id while `ps` runs.
      duringPs: () => launching.add(S1),
    });
    loadHeld(h.roster, S1, 2 ** 22);
    await h.watcher.scan();
    await sleep(1300);
    await h.watcher.scan();
    expect(launching.has(S1)).toBe(true);
    expect(existsSync(path)).toBe(true);
    expect(h.ended).toEqual([]);
    expect(h.wire(S1)).toMatchObject({ holder: "host", live: true });
  });

  it("keeps a refusing socket while its host process is alive", async () => {
    const path = join(dir, `${S1}.sock`);
    await staleSocket(path);
    const h = harness({ processes: new Set([S1.slice(0, 8)]) });
    await h.watcher.scan();
    await sleep(1300);
    await h.watcher.scan();
    expect(existsSync(path)).toBe(true);
    expect(h.ended).toEqual([]);
  });

  it("reconcile closes the rows of vanished hosts (no socket or dead pid, no process) with HL4", async () => {
    const dead = sleeper();
    await new Promise((resolve) => {
      dead.once("exit", resolve);
      dead.kill("SIGKILL");
    });
    const h = harness({
      openHosts: [
        { sessionId: S1, hostPid: dead.pid as number },
        { sessionId: S2, hostPid: process.pid },
      ],
      processes: new Set([S2.slice(0, 8)]),
    });
    // S1 was held when the core stopped (loaded from the store).
    h.roster.load(
      [
        {
          sessionId: S1,
          projectId: "prj_A",
          cwd: ROOT,
          relativeCwd: "",
          title: null,
          origin: "hub",
          kind: null,
          state: "working",
          stateSince: 0,
          waitingFor: null,
          activityKind: "working",
          activitySince: 0,
          currentTool: null,
          live: true,
          pid: null,
          backgroundId: null,
          provider: "claude",
          backgroundState: null,
          holder: "host",
          endReason: null,
          alert: null,
          alertAt: null,
          lastTurnEndAt: null,
          seenTurnEndAt: null,
          prompted: true,
          warning: null,
          removedAt: null,
          firstSeenAt: Date.now(),
          startedAt: null,
          lastActivityAt: Date.now(),
          lastHookAt: null,
          updatedAt: Date.now(),
        },
      ],
      Date.now(),
      [{ sessionId: S1, hostPid: dead.pid as number, claudePid: null }],
    );
    expect(h.wire(S1)).toMatchObject({ holder: "host", steer: { reason: "host_unreachable" } });
    await h.watcher.reconcileHosts("start", 5000);
    expect(h.ended).toEqual([{ sessionId: S1, reason: "vanished" }]);
    expect(h.wire(S1)).toMatchObject({
      holder: "none",
      live: false,
      state: "asleep",
      steer: { continue: true },
    });
  });

  it("reconcile(wake) re-reads a host whose frames were lost and reconnects through busy", async () => {
    const host = await fake(S1);
    const h = harness();
    await h.watcher.reconcileHosts("start", 5000);
    expect(h.wire(S1)).toMatchObject({ state: "idle" });
    // The host started a turn while its frames were lost (e.g. across a sleep).
    host.state = "working";
    host.releaseDelayMs = 250;
    const started = Date.now();
    await h.watcher.reconcileHosts("wake", 5000);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(h.links.get(S1)).toBeDefined();
    expect(h.wire(S1)).toMatchObject({ holder: "host", state: "working", steer: { reason: null } });
    expect(host.connections.length).toBeGreaterThanOrEqual(2);
    expect(host.frames().every((f) => f.t === "hello")).toBe(true);
    expect(h.signals.some((s) => s.frame.t === "link_lost")).toBe(false);
  });

  it("links hosts with a spent budget: the step keeps a 1 s floor (start and wake)", async () => {
    const host = await fake(S1);
    const h = harness();
    await h.watcher.reconcileHosts("start", 0);
    expect(h.links.get(S1)).toBeDefined();
    host.state = "working";
    host.releaseDelayMs = 150;
    await h.watcher.reconcileHosts("wake", 0);
    expect(h.links.get(S1)).toBeDefined();
    expect(h.wire(S1)).toMatchObject({ holder: "host", state: "working", steer: { reason: null } });
    expect(host.frames().every((f) => f.t === "hello")).toBe(true);
  });

  it("a link that dropped across a wake ends linked with the host's new state, only hello sent", async () => {
    const host = await fake(S1);
    const h = harness();
    await h.watcher.reconcileHosts("start", 5000);
    expect(h.wire(S1)).toMatchObject({ state: "idle", steer: { message: true } });
    // While the Mac slept the host dropped the core and started a turn; it is still alive.
    host.state = "working";
    host.drop();
    await h.watcher.reconcileHosts("wake", 5000);
    await until("linked", () => h.links.get(S1) !== undefined, 3000);
    expect(h.wire(S1)).toMatchObject({
      live: true,
      holder: "host",
      state: "working",
      steer: { message: true, reason: null },
    });
    expect(host.frames().every((f) => f.t === "hello")).toBe(true);
    expect(h.ended).toEqual([]);
  });

  it("the periodic rescan closes the row of a held host that exited unlinked (vanished)", async () => {
    const dead = sleeper();
    await new Promise((resolve) => {
      dead.once("exit", resolve);
      dead.kill("SIGKILL");
    });
    const h = harness({
      openHosts: [{ sessionId: S1, hostPid: dead.pid as number }],
      rescanMs: 100,
    });
    h.watcher.start();
    await until("vanished", () => h.ended.length > 0, 3000);
    expect(h.ended).toEqual([{ sessionId: S1, reason: "vanished" }]);
    expect(h.signals.at(-1)?.frame).toEqual({ t: "link_lost", hostAlive: false });
  });

  it("the wake re-read leaves the link of a launch in flight alone", async () => {
    const host = await fake(S1);
    const h = harness({ launching: new Set([S1]) });
    // The launcher's own link (the watcher skips sockets of launches in flight).
    const link = await h.links.connect(S1, host.path, null);
    await h.watcher.reconcileHosts("wake", 5000);
    expect(h.links.get(S1)).toBe(link);
    expect(link.closed).toBe(false);
    expect(host.connections).toHaveLength(1);
    expect(h.signals.some((s) => s.frame.t === "link_lost")).toBe(false);
  });

  it("a host that answers its first hello too late is linked by the follow-up scan ~1 s later", async () => {
    const host = await fake(S1, (h) => {
      h.firstHelloDelayMs = 1500;
    });
    const h = harness();
    await h.watcher.reconcileHosts("start", 5000);
    expect(h.links.get(S1)).toBeUndefined();
    const after = Date.now();
    // No rescan runs (the watcher was never started): only the follow-up scan can link it.
    await until("linked by the follow-up scan", () => h.links.get(S1) !== undefined, 3000);
    expect(Date.now() - after).toBeLessThan(2500);
    expect(h.wire(S1)).toMatchObject({ holder: "host", steer: { reason: null } });
    expect(host.frames().every((f) => f.t === "hello")).toBe(true);
  });

  it("the wake re-read leaves a link whose command waits for its ack alone", async () => {
    const host = await fake(S1);
    const h = harness();
    await h.watcher.reconcileHosts("start", 5000);
    const link = h.links.get(S1);
    if (!link) throw new Error("not linked");
    const answer = link.command({ t: "message", text: "hi", msgId: "msg_1" }, 5000);
    await until("command sent", () => host.frames().some((f) => f.t === "message"));
    await h.watcher.reconcileHosts("wake", 5000);
    expect(h.links.get(S1)).toBe(link);
    expect(link.closed).toBe(false);
    expect(host.connections).toHaveLength(1);
    host.ackAll();
    expect(await answer).toMatchObject({ kind: "ack", ack: { ok: true } });
  });

  it("unlinks a host whose session the roster refuses (cwd under no root); a rescan tries again", async () => {
    const host = await fake(S1, (h) => {
      h.cwd = "/elsewhere";
    });
    const h = harness();
    await h.watcher.reconcileHosts("start", 5000);
    expect(h.links.get(S1)).toBeUndefined();
    expect(h.roster.entry(S1)).toBeUndefined();
    expect(host.connections).toHaveLength(1);
    // The host's one slot is free again (once it saw the close): a later scan gets `ready`,
    // and lets go again.
    await sleep(100);
    await h.watcher.scan();
    expect(host.connections).toHaveLength(2);
    expect(h.links.get(S1)).toBeUndefined();
    expect(host.frames().every((f) => f.t === "hello")).toBe(true);
  });

  it("the directory watch links a host whose socket appears", async () => {
    const h = harness();
    // A watcher with the dir watch on (the harness one has it off).
    const watching = new HostWatcher({
      hostsDir: dir,
      links: h.links,
      onSignal: (signal) => h.roster.apply(signal),
      endHost: () => {},
      openHosts: () => [],
      isLaunching: () => false,
      log: createLogger({ dir: null, stderr: () => {} }),
      hostProcesses: async () => new Set(),
      // Only the dir watch may link it here (no rescan within the test).
      timings: { rescanMs: 600_000 },
    });
    watching.start();
    cleanup.push(() => watching.stop());
    // macOS starts the directory's event stream asynchronously, on a loaded machine only after the
    // socket is there: that event is then lost for good (the 10 s rescan covers it in the core), so
    // the directory is changed until the watch notices.
    await sleep(200);
    await fake(S1);
    const nudge = setInterval(() => writeFileSync(join(dir, "nudge.tmp"), ""), 250);
    try {
      await until("linked", () => h.links.get(S1) !== undefined, 8000);
    } finally {
      clearInterval(nudge);
    }
    expect(h.wire(S1)).toMatchObject({ holder: "host" });
  });
});

describe("parseHostProcesses", () => {
  it("finds agent-hub-host titles by id prefix", () => {
    const out = [
      "  101 agent-hub-host 0b5f6c2e",
      "  102 node /x/agent-hub-host 1c6a7d3f",
      "  103 agent-hub-host 2d7b8e40 ",
      "  104 agent-hub-host",
    ].join("\n");
    expect([...parseHostProcesses(out)].sort()).toEqual(["0b5f6c2e", "2d7b8e40"]);
  });
});

describe("X7: identity by start time", () => {
  it("HL5: a pid reused by another process ends the session, no signal needed", async () => {
    const pidHolder = sleeper();
    children.push(pidHolder);
    const host = await fake(S1, (h) => {
      h.pid = pidHolder.pid as number;
    });
    const asked: Array<{ pid: number; startTime: string | null }> = [];
    const h = harness({
      openHosts: [{ sessionId: S1, hostPid: pidHolder.pid as number, startTime: "T1" }],
      extra: {
        identify: async (record) => {
          asked.push(record);
          return "other";
        },
      },
    });
    await h.watcher.reconcileHosts("start", 5000);
    await host.close();
    await until("ended", () => h.ended.length > 0, 3000);
    expect(h.ended).toEqual([{ sessionId: S1, reason: "link_lost" }]);
    expect(asked).toEqual([{ pid: pidHolder.pid as number, startTime: "T1" }]);
    // The reused pid is alive and was never signalled.
    expect(pidHolder.exitCode).toBeNull();
    expect(pidHolder.signalCode).toBeNull();
  });

  it("win32: a vanished check uses the identity, never ps", async () => {
    const identities = new Map([
      [S1, "gone"],
      [S2, "other"],
      [S3, "same"],
    ]);
    let psCalls = 0;
    const open: OpenHost[] = [S1, S2, S3].map((sessionId, i) => ({
      sessionId,
      hostPid: 2 ** 22 + i,
      startTime: "T",
    }));
    const h = harness({
      openHosts: open,
      extra: {
        platform: "win32",
        isAlive: () => false,
        hostProcesses: async () => {
          psCalls += 1;
          return new Set();
        },
        identify: async (record) => {
          const row = open.find((r) => r.hostPid === record.pid);
          return (identities.get(row?.sessionId ?? "") ?? "unknown") as never;
        },
      },
    });
    await h.watcher.rescan();
    expect(psCalls).toBe(0);
    expect(h.ended).toEqual([
      { sessionId: S1, reason: "vanished" },
      { sessionId: S2, reason: "vanished" },
    ]);
  });

  it.each([
    ["other", true],
    ["same", false],
    ["unknown", false],
  ])(
    "win32: a refused socket with identity %s is stale: %s (never ps)",
    async (identity, stale) => {
      const path = join(dir, `${S1}.sock`);
      await staleSocket(path);
      let asked = 0;
      const h = harness({
        openHosts: [{ sessionId: S1, hostPid: process.pid, startTime: "T" }],
        extra: {
          platform: "win32",
          hostProcesses: async () => {
            throw new Error("ps must not run on win32");
          },
          identify: async () => {
            asked += 1;
            return identity as never;
          },
        },
      });
      await h.watcher.scan();
      await until("asked", () => asked > 0, 5000);
      await new Promise((resolve) => setImmediate(resolve));
      expect(h.ended).toEqual(stale ? [{ sessionId: S1, reason: "stale_socket" }] : []);
      expect(existsSync(path)).toBe(!stale);
    },
  );

  it("backfills a missing start time after a relink, once the link is open and the pid agrees", async () => {
    const host = await fake(S1, (f) => {
      f.pid = 4242;
    });
    const stored: unknown[] = [];
    const h = harness({
      openHosts: [{ sessionId: S1, hostPid: 4242, startTime: null }],
      extra: {
        startTimeOf: async () => "T5",
        backfillStartTime: (...args) => stored.push(args),
      },
    });
    await h.watcher.reconcileHosts("start", 5000);
    await until("backfilled", () => stored.length > 0, 3000);
    expect(stored).toEqual([[S1, 4242, "T5"]]);
    void host;
  });

  it("leaves the record as it is when the start time cannot be read", async () => {
    await fake(S1, (f) => {
      f.pid = 4242;
    });
    const stored: unknown[] = [];
    const h = harness({
      openHosts: [{ sessionId: S1, hostPid: 4242, startTime: null }],
      extra: { startTimeOf: async () => null, backfillStartTime: (...a) => stored.push(a) },
    });
    await h.watcher.reconcileHosts("start", 5000);
    await sleep(100);
    expect(stored).toEqual([]);
  });

  it("does not backfill a record that already has a start time", async () => {
    await fake(S1, (f) => {
      f.pid = 4242;
    });
    const stored: unknown[] = [];
    const h = harness({
      openHosts: [{ sessionId: S1, hostPid: 4242, startTime: "T1" }],
      extra: { startTimeOf: async () => "T5", backfillStartTime: (...a) => stored.push(a) },
    });
    await h.watcher.reconcileHosts("start", 5000);
    await sleep(100);
    expect(stored).toEqual([]);
  });
});
