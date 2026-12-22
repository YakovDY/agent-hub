/**
 * Recovery in a spawned core with a fake `claudeBin` (story 1.7, criteria 1–5, 9): the
 * reconcile runs between the hook ingress and the API bind, a session whose process died while
 * the core was down is `asleep` in the first snapshot (one poll, no second), a failing poll
 * keeps stored states and ends within 5 s, and the dev-only clock jump drives a wake reconcile
 * that ends in `resync {reason: "reconcile"}`.
 *
 * The fake `claude` switches on a `mode` file in the temp dir and counts its runs in `calls`.
 */
import { type ChildProcess, spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AdminPairingCode,
  ReadyFrame,
  ResyncFrame,
  Snapshot,
  type Snapshot as SnapshotType,
} from "@agent-hub/contract";
import { afterEach, beforeEach, expect, it } from "vitest";
import { posixOnly } from "../../../test-support/platform.ts";
import {
  adminRequest,
  BASE_API,
  type CoreProcess,
  freeOffset,
  holdPorts,
  startCore,
  waitForMeta,
} from "./support/core-process.ts";
import { DeviceClient, fetchHttp, newCommandId } from "./support/device-client.ts";
import { createSandbox, type Sandbox } from "./support/sandbox.ts";

const gated = posixOnly("sh claude stub, POSIX signals and modes");

const S1 = "cccccccc-3333-4333-8333-333333333333";

async function until<T>(what: string, ms: number, probe: () => Promise<T | null>): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value !== null) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Every JSON log line the core wrote under `home/logs`, in file order. */
function logLines(home: string): Array<Record<string, unknown>> {
  const dir = join(home, "logs");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".jsonl"))
    .sort()
    .flatMap((name) =>
      readFileSync(join(dir, name), "utf8")
        .split("\n")
        .filter((line) => line.startsWith("{"))
        .map((line) => JSON.parse(line) as Record<string, unknown>),
    );
}

/** Log lines of the last core start only (from its `core_starting`). */
function lastRunLogs(home: string): Array<Record<string, unknown>> {
  const lines = logLines(home);
  let from = 0;
  lines.forEach((line, index) => {
    if (line.event === "core_starting") from = index;
  });
  return lines.slice(from);
}

interface Socket {
  frames: unknown[];
  next(predicate: (frame: unknown) => boolean, ms?: number): Promise<unknown>;
  close(): void;
}

async function openSocket(
  apiPort: number,
  token: string,
  resume?: { epoch: string; seq: number },
): Promise<Socket> {
  const ws = new WebSocket(`ws://127.0.0.1:${apiPort}/api/v1/events`);
  const frames: unknown[] = [];
  const waiters = new Set<() => void>();
  ws.addEventListener("message", (event) => {
    const frame = JSON.parse(String(event.data)) as { op?: string };
    if (frame.op === "ping") ws.send(JSON.stringify({ op: "pong" }));
    frames.push(frame);
    for (const waiter of [...waiters]) waiter();
  });
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve);
    ws.addEventListener("error", () => reject(new Error("socket error")));
  });
  ws.send(JSON.stringify({ op: "auth", token, ...(resume ? { resume } : {}) }));
  const next = (predicate: (frame: unknown) => boolean, ms = 5000) =>
    new Promise<unknown>((resolve, reject) => {
      const check = () => {
        const hit = frames.find(predicate);
        if (hit === undefined) return;
        clearTimeout(timer);
        waiters.delete(check);
        resolve(hit);
      };
      const timer = setTimeout(() => {
        waiters.delete(check);
        reject(new Error(`no matching frame in ${ms} ms: ${JSON.stringify(frames)}`));
      }, ms);
      waiters.add(check);
      check();
    });
  await next((frame) => (frame as { op?: string }).op === "ready");
  return { frames, next, close: () => ws.close() };
}

const isOp = (op: string) => (frame: unknown) => (frame as { op?: string }).op === op;

gated.describe("recovery in a spawned core (fake claudeBin)", { timeout: 60_000 }, () => {
  let root: string;
  let home: string;
  let sandbox: Sandbox;
  let cores: CoreProcess[] = [];
  let sleeper: ChildProcess | null = null;
  let modeFile: string;
  let callsFile: string;
  let rowsFile: string;
  let fakeClaude: string;

  const calls = () =>
    existsSync(callsFile) ? readFileSync(callsFile, "utf8").split("\n").filter(Boolean).length : 0;

  beforeEach(() => {
    // Short path: a macOS Unix socket path is at most 103 bytes.
    root = mkdtempSync(join(tmpdir(), "ah-"));
    home = join(root, "h");
    mkdirSync(home);
    sandbox = createSandbox("recovery-e2e");
    modeFile = join(root, "mode");
    callsFile = join(root, "calls");
    rowsFile = join(root, "rows.json");
    fakeClaude = join(root, "claude");
    writeFileSync(
      fakeClaude,
      [
        "#!/bin/sh",
        `echo x >> '${callsFile}'`,
        `case "$(cat '${modeFile}')" in`,
        `  rows) cat '${rowsFile}' ;;`,
        "  empty) echo '[]' ;;",
        "  hang) exec sleep 30 ;;",
        "  *) exit 7 ;;",
        "esac",
        "",
      ].join("\n"),
    );
    chmodSync(fakeClaude, 0o755);
    writeFileSync(modeFile, "rows");
    writeFileSync(
      join(home, "config.json"),
      JSON.stringify({
        claudeBin: fakeClaude,
        // No scheduled poll during a test: only the reconcile's and the first discovery poll.
        pollBusyMs: 60_000,
        pollIdleMs: 60_000,
        // Never the real Swttch registry.
        swttch: { registryDir: join(root, "no-registry") },
      }),
    );
  });

  afterEach(async () => {
    await heldPorts?.();
    heldPorts = null;
    for (const core of cores) {
      if (core.child.exitCode === null && core.child.signalCode === null) {
        core.child.kill("SIGKILL");
        await core.exit;
      }
    }
    cores = [];
    if (sleeper && sleeper.exitCode === null && sleeper.signalCode === null) {
      sleeper.kill("SIGKILL");
    }
    sleeper = null;
    rmSync(root, { recursive: true, force: true });
    sandbox.remove();
  });

  /** Ports of a killed core, held until its restart (released by `again` or `afterEach`). */
  let heldPorts: (() => Promise<void>) | null = null;

  function start(offset: number, dev = false): CoreProcess {
    const core = startCore(home, offset, { dev });
    cores.push(core);
    return core;
  }

  /** Releases the held ports, then starts the core on them again. */
  async function again(offset: number): Promise<CoreProcess> {
    await heldPorts?.();
    heldPorts = null;
    return start(offset);
  }

  /**
   * A first start on a fresh offset. Parallel test files (and other worktrees) pick offsets
   * from one range, so a lost race (exit 75) picks again.
   */
  async function boot(dev = false): Promise<{ core: CoreProcess; offset: number }> {
    for (let attempt = 1; ; attempt += 1) {
      const offset = await freeOffset();
      const core = start(offset, dev);
      try {
        await waitForMeta(BASE_API + offset, core);
        return { core, offset };
      } catch (error) {
        if (attempt >= 3 || !String(error).includes("core exited 75")) throw error;
      }
    }
  }

  /** kill -9, then hold the core's ports until `again`. */
  async function killCore(core: CoreProcess, offset: number): Promise<void> {
    core.child.kill("SIGKILL");
    await core.exit;
    heldPorts = await holdPorts(offset);
  }

  /**
   * Run 1: a core lists a live `sleep` child as a busy session under a registered sandbox
   * root. Returns the paired client and the last snapshot (epoch and seq of run 1).
   */
  async function liveSession() {
    const project = sandbox.dir("proj");
    sleeper = spawn("sleep", ["300"], { stdio: "ignore" });
    const pid = sleeper.pid;
    if (pid === undefined) throw new Error("sleep did not start");
    writeFileSync(
      rowsFile,
      JSON.stringify([
        {
          pid,
          cwd: project,
          kind: "interactive",
          startedAt: Date.now(),
          sessionId: S1,
          status: "busy",
        },
      ]),
    );
    const { core, offset } = await boot();
    const apiPort = BASE_API + offset;
    const code = AdminPairingCode.parse(
      (await adminRequest(join(home, "admin.sock"), "POST", "/admin/v1/pairing-codes")).body,
    );
    const client = await DeviceClient.create(fetchHttp(`http://127.0.0.1:${apiPort}`));
    await client.pair(code.code, "Test");
    await client.signIn();
    const registered = await client.command("projects.register", {
      commandId: newCommandId(),
      path: project,
    });
    expect(registered.status).toBe(200);
    const snapshot = await until("live session", 10_000, async () => {
      const snap = await readSnapshot(client);
      const session = snap.sessions.find((s) => s.sessionId === S1);
      return session?.live && session.state === "working" ? snap : null;
    });
    return { core, client, snapshot, pid, apiPort, offset };
  }

  async function readSnapshot(client: DeviceClient): Promise<SnapshotType> {
    const response = await client.http({
      method: "GET",
      url: "/api/v1/snapshot",
      token: client.token ?? "",
    });
    if (response.status !== 200) throw new Error(`snapshot answered ${response.status}`);
    return Snapshot.parse(response.body);
  }

  it("criteria 1–3: after kill -9 and a dead process, the first snapshot shows asleep from one reconcile poll", async () => {
    const run1 = await liveSession();
    const { offset } = run1;
    await killCore(run1.core, offset);
    sleeper?.kill("SIGKILL");
    await new Promise((resolve) => sleeper?.once("exit", resolve));
    writeFileSync(modeFile, "empty");
    writeFileSync(callsFile, "");

    const core = await again(offset);
    const meta = await waitForMeta(run1.apiPort, core);
    expect(meta.epoch).not.toBe(run1.snapshot.epoch);
    await run1.client.signIn();
    const snapshot = await readSnapshot(run1.client);
    expect(snapshot.sessions.find((s) => s.sessionId === S1)).toMatchObject({
      live: false,
      state: "asleep",
      endReason: null,
      activity: { kind: "sleeping" },
    });
    expect(snapshot.health.agentsPoll).toBe("ok");
    expect(Date.parse(snapshot.core.reconciledAt)).toBeGreaterThanOrEqual(
      Date.parse(snapshot.core.startedAt),
    );
    // One poll (the reconcile's), no second.
    expect(calls()).toBe(1);

    // The reconcile finished before the core reported ready (and so before the API bound).
    const logs = lastRunLogs(home);
    const finished = logs.findIndex(
      (l) => l.event === "reconcile_finished" && l.trigger === "start" && l.poll === "ok",
    );
    const ready = logs.findIndex((l) => l.event === "core_ready");
    expect(finished).toBeGreaterThan(0);
    expect(ready).toBeGreaterThan(finished);
    expect(logs[finished]?.ms).toBeLessThanOrEqual(5000);

    // A client resuming with the old epoch must reload.
    const socket = await openSocket(run1.apiPort, run1.client.token ?? "", {
      epoch: run1.snapshot.epoch,
      seq: run1.snapshot.seq,
    });
    expect(ResyncFrame.parse(await socket.next(isOp("resync")))).toEqual({
      op: "resync",
      epoch: meta.epoch,
      seq: expect.any(Number),
      reason: "epoch_changed",
    });
    socket.close();

    // Not a dev core: no debug route.
    const jump = await adminRequest(
      join(home, "admin.sock"),
      "POST",
      "/admin/v1/debug/clock-jump",
      {
        ms: 60_000,
      },
    );
    expect(jump.status).toBe(404);
  });

  it("criterion 4: a hanging claudeBin fails the reconcile poll twice within 5 s and keeps stored states", async () => {
    const run1 = await liveSession();
    const { offset } = run1;
    await killCore(run1.core, offset);
    writeFileSync(modeFile, "hang");
    writeFileSync(callsFile, "");

    const core = await again(offset);
    await waitForMeta(run1.apiPort, core, 10_000);
    await run1.client.signIn();
    const snapshot = await readSnapshot(run1.client);
    expect(snapshot.health.agentsPoll).toBe("failing");
    expect(snapshot.sessions.find((s) => s.sessionId === S1)).toMatchObject({
      live: true,
      state: "working",
      pid: run1.pid,
    });
    expect(calls()).toBe(2);
    const finished = lastRunLogs(home).find((l) => l.event === "reconcile_finished");
    expect(finished).toMatchObject({ trigger: "start", poll: "failed" });
    expect(Number(finished?.ms)).toBeLessThanOrEqual(5000);
  });

  it("criterion 5: a dev clock jump starts reconcile(wake) within 1.5 s and ends in resync {reconcile}", async () => {
    const { offset } = await boot(true);
    const apiPort = BASE_API + offset;
    const sock = join(home, "admin.sock");
    const code = AdminPairingCode.parse(
      (await adminRequest(sock, "POST", "/admin/v1/pairing-codes")).body,
    );
    const client = await DeviceClient.create(fetchHttp(`http://127.0.0.1:${apiPort}`));
    await client.pair(code.code, "Test");
    await client.signIn();
    const socket = await openSocket(apiPort, client.token ?? "");
    const ready = ReadyFrame.parse(socket.frames.find(isOp("ready")));

    const requestedAt = Date.now();
    const jump = await adminRequest(sock, "POST", "/admin/v1/debug/clock-jump", { ms: 60_000 });
    expect(jump).toEqual({ status: 202, body: {} });
    const resync = ResyncFrame.parse(await socket.next(isOp("resync"), 5000));
    expect(resync).toMatchObject({ epoch: ready.epoch, reason: "reconcile" });

    // The resync goes out just before the reconcile's last log line.
    await until("reconcile(wake) finished", 5000, async () =>
      lastRunLogs(home).some((l) => l.event === "reconcile_finished" && l.trigger === "wake")
        ? true
        : null,
    );
    const logs = lastRunLogs(home);
    const started = logs.find((l) => l.event === "reconcile_started" && l.trigger === "wake");
    expect(started).toBeDefined();
    expect(Date.parse(String(started?.at)) - requestedAt).toBeLessThanOrEqual(1500);
    expect(logs).toContainEqual(
      expect.objectContaining({ event: "clock_jump_requested", ms: 60_000 }),
    );
    expect(logs).toContainEqual(expect.objectContaining({ event: "wake_detected" }));
    expect(logs).toContainEqual(
      expect.objectContaining({ event: "reconcile_finished", trigger: "wake", poll: "skipped" }),
    );
    socket.close();
  });
});
