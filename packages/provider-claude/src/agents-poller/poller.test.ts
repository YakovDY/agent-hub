import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Timers } from "@agent-hub/core/internal/domain/clock";
import { createLogger } from "@agent-hub/core/internal/log";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { macOnly } from "../../../../test-support/platform.ts";
import type { PollFailedSignal, PollSignal } from "../signals.ts";
import {
  AgentsPoller,
  parseTimeOutput,
  type RunHandle,
  type RunResult,
  runAgentsJson,
} from "./poller.ts";

const ROWS = [
  {
    pid: 4242,
    cwd: "/w/a",
    kind: "interactive",
    startedAt: 1764600000000,
    sessionId: "11111111-1111-4111-8111-111111111111",
    name: "secret title",
    status: "idle",
  },
];

// Spawns real shells and `/usr/bin/time`: a loaded machine (a build running) needs more than the 5 s default.
describe("runAgentsJson with a fake claudeBin", { timeout: 60_000 }, () => {
  let dir: string;
  const script = (name: string, body: string) => {
    const path = join(dir, name);
    writeFileSync(path, `#!/bin/sh\n${body}\n`);
    chmodSync(path, 0o755);
    return path;
  };

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "ah-claude-"));
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("runs `agents --json` and returns stdout", async () => {
    const bin = script(
      "rows",
      `[ "$1" = agents ] && [ "$2" = --json ] || exit 9\ncat <<'JSON'\n${JSON.stringify(ROWS)}\nJSON`,
    );
    const result = await runAgentsJson(bin, 15_000).result;
    expect(result.ok).toBe(true);
    expect(result.ok && JSON.parse(result.stdout)).toEqual(ROWS);
  });

  it("X7: a timeout kills the tree through the lifecycle (POSIX: the group, at once)", async () => {
    const bin = script("slow", "sleep 30");
    const calls: Array<[number, string]> = [];
    const lifecycle = {
      killTree: async (pid: number, signal: string, options?: { exited?: () => boolean }) => {
        calls.push([pid, signal]);
        expect(options?.exited?.()).toBe(false);
        process.kill(pid, "SIGKILL");
        return true;
      },
    };
    const result = await runAgentsJson(bin, 200, "/nonexistent/time", "win32", lifecycle as never)
      .result;
    expect(result).toEqual({ ok: false, reason: "timeout", cpuMs: null });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[1]).toBe("SIGKILL");
  });

  it("X7: win32 falls back to killing the child itself when the tree kill fails", async () => {
    const pidFile = join(dir, "fallback.pid");
    const bin = script(
      "slow-fallback",
      `echo $$ > '${pidFile}.tmp'; mv '${pidFile}.tmp' '${pidFile}'; exec sleep 30`,
    );
    const lifecycle = { killTree: async () => false };
    const run = runAgentsJson(bin, 3000, "/nonexistent/time", "win32", lifecycle as never);
    expect(await run.result).toMatchObject({ ok: false, reason: "timeout" });
    const pid = Number(readFileSync(pidFile, "utf8").trim());
    await expect
      .poll(
        () => {
          try {
            process.kill(pid, 0);
            return "alive";
          } catch {
            return "dead";
          }
        },
        { timeout: 5000 },
      )
      .toBe("dead");
  });

  it("X5: off macOS spawns claudeBin directly with null CPU", async () => {
    const bin = script("direct", `[ "$1" = agents ] && [ "$2" = --json ] || exit 9\necho '[]'`);
    const result = await runAgentsJson(bin, 15_000, "/nonexistent/time", "linux").result;
    expect(result).toEqual({ ok: true, stdout: "[]\n", cpuMs: null });
  });

  it("X5: off macOS a missing claudeBin is spawn ENOENT", async () => {
    expect(
      await runAgentsJson(join(dir, "missing"), 15_000, "/nonexistent/time", "linux").result,
    ).toEqual({ ok: false, reason: "spawn", code: "ENOENT", cpuMs: null });
  });

  it("reports a non-zero exit with its code", async () => {
    const bin = script("fail", "echo oops >&2; exit 3");
    expect(await runAgentsJson(bin, 15_000).result).toEqual({
      ok: false,
      reason: "exit",
      code: "3",
      // CPU comes from `/usr/bin/time -p`, which only macOS has (X5): null elsewhere.
      cpuMs: process.platform === "darwin" ? expect.any(Number) : null,
    });
  });

  it("kills the child at the timeout", async () => {
    const bin = script("slow", "exec sleep 30");
    const started = Date.now();
    expect(await runAgentsJson(bin, 200).result).toEqual({
      ok: false,
      reason: "timeout",
      cpuMs: null,
    });
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it("kills the whole process group at the timeout: a grandchild is gone too", async () => {
    const pidFile = join(dir, "grandchild.pid");
    // The pid file is written atomically (tmp + mv), and the timeout leaves the shell ample time
    // to start under a loaded machine: the test needs the file before the timeout fires.
    const bin = script(
      "tree",
      `sleep 30 &\necho $! > '${pidFile}.tmp'\nmv '${pidFile}.tmp' '${pidFile}'\nwait`,
    );
    expect(await runAgentsJson(bin, 6000).result).toMatchObject({ ok: false, reason: "timeout" });
    const pid = Number(readFileSync(pidFile, "utf8").trim());
    expect(pid).toBeGreaterThan(0);
    const alive = () => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    const deadline = Date.now() + 15_000;
    while (alive() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    expect(alive()).toBe(false);
  });

  macOnly("CPU comes from BSD /usr/bin/time -p; elsewhere it is null by design (X5)").it(
    "reports the child's user+sys CPU from /usr/bin/time -p",
    async () => {
      // About 0.1 s of CPU: `time -p` prints hundredths, so it only has to be well above 0.01 s. A
      // longer burn (600000 rounds, 1.5 s of CPU) stretches to over the 10 s kill timeout when the
      // machine is shared by many busy processes, and the poll then reports `timeout`.
      const bin = script("burn", `i=0\nwhile [ $i -lt 30000 ]; do i=$((i+1)); done\necho '[]'`);
      const result = await runAgentsJson(bin, 10_000).result;
      expect(result).toMatchObject({ ok: true, stdout: "[]\n" });
      expect(result.cpuMs).toBeGreaterThan(0);
    },
  );

  it("reports a missing binary as a spawn failure", async () => {
    expect(await runAgentsJson(join(dir, "missing"), 15_000).result).toMatchObject({
      ok: false,
      reason: "spawn",
      code: "ENOENT",
    });
  });

  it("reports a binary that is not executable as a spawn failure", async () => {
    const path = join(dir, "not-exec");
    writeFileSync(path, "#!/bin/sh\necho '[]'\n");
    chmodSync(path, 0o644);
    expect(await runAgentsJson(path, 15_000).result).toMatchObject({
      ok: false,
      reason: "spawn",
      code: "EACCES",
    });
  });

  it("kill() ends an in-flight child", async () => {
    const bin = script("slow2", "exec sleep 30");
    const handle = runAgentsJson(bin, 10_000);
    setTimeout(() => handle.kill(), 50);
    const result = await handle.result;
    expect(result.ok).toBe(false);
  });
});

/** Manual timers and clock: `advance` runs due timers in order and lets promises settle. */
class ManualTime implements Timers {
  mono = 0;
  wall = Date.parse("2026-12-01T10:00:00.000Z");
  private next = 1;
  private readonly pending = new Map<number, { at: number; fn: () => void }>();
  readonly clock = { wall: () => this.wall, mono: () => this.mono };

  set(fn: () => void, ms: number): unknown {
    const id = this.next++;
    this.pending.set(id, { at: this.mono + ms, fn });
    return id;
  }

  clear(handle: unknown): void {
    this.pending.delete(handle as number);
  }

  get scheduled(): number[] {
    return [...this.pending.values()].map((t) => t.at - this.mono);
  }

  async advance(ms: number): Promise<void> {
    const end = this.mono + ms;
    for (;;) {
      await flush();
      const due = [...this.pending.entries()]
        .filter(([, t]) => t.at <= end)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      this.pending.delete(due[0]);
      this.wall += due[1].at - this.mono;
      this.mono = due[1].at;
      due[1].fn();
    }
    this.wall += end - this.mono;
    this.mono = end;
    await flush();
  }
}

async function flush() {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

function controllableRun(time: ManualTime) {
  const runs: Array<{ startedAt: number; resolve: (r: RunResult) => void; killed: boolean }> = [];
  const run = (): RunHandle => {
    let resolve: (r: RunResult) => void = () => {};
    const result = new Promise<RunResult>((r) => {
      resolve = r;
    });
    const entry = { startedAt: time.mono, resolve, killed: false };
    runs.push(entry);
    return {
      result,
      kill() {
        entry.killed = true;
      },
    };
  };
  return { runs, run };
}

describe("AgentsPoller scheduling", () => {
  function setup(options: { projects?: boolean; busy?: boolean } = {}) {
    const time = new ManualTime();
    const { runs, run } = controllableRun(time);
    const state = { projects: options.projects ?? true, busy: options.busy ?? false };
    const signals: Array<PollSignal | PollFailedSignal> = [];
    const logLines: string[] = [];
    const poller = new AgentsPoller({
      run,
      hasProjects: () => state.projects,
      anyBusy: () => state.busy,
      busyMs: 4000,
      idleMs: 15000,
      noProjectRecheckMs: 1000,
      onSignal: (signal) => signals.push(signal),
      log: createLogger({ dir: null, mirrorToStderr: true, stderr: (l) => logLines.push(l) }),
      clock: time.clock,
      timers: time,
    });
    return { time, runs, state, signals, logLines, poller };
  }

  it("polls at once, then 15 s after the last start while idle", async () => {
    const { time, runs, poller, signals } = setup();
    poller.start();
    await time.advance(0);
    expect(runs.map((r) => r.startedAt)).toEqual([0]);
    await time.advance(300);
    runs[0]?.resolve({ ok: true, stdout: JSON.stringify(ROWS) });
    await time.advance(0);
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({
      kind: "poll",
      rows: ROWS,
      startedAt: { mono: 0 },
      endedAt: { mono: 300 },
    });
    expect(time.scheduled).toEqual([14_700]);
    await time.advance(14_700);
    expect(runs.map((r) => r.startedAt)).toEqual([0, 15_000]);
    poller.stop();
  });

  it("polls 4 s after the last start while a session is busy", async () => {
    const { time, runs, poller, state } = setup({ busy: true });
    poller.start();
    await time.advance(0);
    await time.advance(500);
    runs[0]?.resolve({ ok: true, stdout: "[]" });
    await time.advance(3500);
    expect(runs.map((r) => r.startedAt)).toEqual([0, 4000]);
    state.busy = false;
    runs[1]?.resolve({ ok: true, stdout: "[]" });
    await time.advance(0);
    expect(time.scheduled).toEqual([15_000]);
    poller.stop();
  });

  it("keeps one poll in flight: a slow poll delays the next until it ends", async () => {
    const { time, runs, poller } = setup({ busy: true });
    poller.start();
    await time.advance(0);
    await time.advance(10_000);
    expect(runs).toHaveLength(1);
    runs[0]?.resolve({ ok: true, stdout: "[]" });
    await time.advance(0);
    expect(runs.map((r) => r.startedAt)).toEqual([0, 10_000]);
    poller.stop();
  });

  it("does not poll while no project is registered, and starts once one is", async () => {
    const { time, runs, poller, state } = setup({ projects: false });
    poller.start();
    await time.advance(5000);
    expect(runs).toHaveLength(0);
    state.projects = true;
    await time.advance(1000);
    expect(runs).toHaveLength(1);
    poller.stop();
  });

  it("turns failures, bad JSON and a non-array into pollFailed, logging reasons only", async () => {
    const { time, runs, poller, signals, logLines } = setup();
    poller.start();
    const results: RunResult[] = [
      { ok: false, reason: "exit", code: "3" },
      { ok: false, reason: "timeout" },
      { ok: true, stdout: "not json /secret/path" },
      { ok: true, stdout: JSON.stringify({ rows: ROWS }) },
      { ok: true, stdout: JSON.stringify([...ROWS, { cwd: 5 }]) },
    ];
    for (const [index, result] of results.entries()) {
      await time.advance(index === 0 ? 0 : 15_000);
      runs[index]?.resolve(result);
      await time.advance(0);
    }
    expect(signals.map((s) => (s.kind === "poll" ? `poll:${s.rows.length}` : s.reason))).toEqual([
      "exit",
      "timeout",
      "bad_json",
      "not_array",
      "poll:1",
    ]);
    const logged = logLines.map((l) => JSON.parse(l));
    expect(logged.map((l) => [l.event, l.reason ?? l.count])).toEqual([
      ["agents_poll_failed", "exit"],
      ["agents_poll_failed", "timeout"],
      ["agents_poll_failed", "bad_json"],
      ["agents_poll_failed", "not_array"],
      ["agents_rows_invalid", 1],
    ]);
    const all = logLines.join("");
    expect(all).not.toContain("secret");
    expect(all).not.toContain("/w/a");
    poller.stop();
  });

  it("stop() kills the in-flight child and ignores its result", async () => {
    const { time, runs, poller, signals } = setup();
    poller.start();
    await time.advance(0);
    poller.stop();
    expect(runs[0]?.killed).toBe(true);
    runs[0]?.resolve({ ok: true, stdout: "[]" });
    await time.advance(60_000);
    expect(signals).toEqual([]);
    expect(runs).toHaveLength(1);
  });

  it("keeps scheduling when hasProjects, run or anyBusy throws, logging the error name only", async () => {
    const time = new ManualTime();
    const { runs, run } = controllableRun(time);
    const logLines: string[] = [];
    const fail = { projects: true, run: false, busy: false };
    const boom = () => {
      throw new TypeError("boom /secret");
    };
    const poller = new AgentsPoller({
      run: () => (fail.run ? boom() : run()),
      hasProjects: () => (fail.projects ? boom() : true),
      anyBusy: () => (fail.busy ? boom() : false),
      busyMs: 4000,
      idleMs: 15000,
      onSignal: () => {},
      log: createLogger({ dir: null, stderr: (l) => logLines.push(l) }),
      clock: time.clock,
      timers: time,
    });
    poller.start();
    await time.advance(0);
    expect(time.scheduled).toEqual([15_000]);
    fail.projects = false;
    fail.run = true;
    await time.advance(15_000);
    expect(time.scheduled).toEqual([15_000]);
    fail.run = false;
    fail.busy = true;
    await time.advance(15_000);
    runs[0]?.resolve({ ok: true, stdout: "[]" });
    await time.advance(0);
    expect(runs.map((r) => r.startedAt)).toEqual([30_000]);
    expect(time.scheduled).toEqual([15_000]);
    expect(logLines.map((l) => JSON.parse(l))).toEqual([
      expect.objectContaining({ event: "agents_poll_tick_failed", name: "TypeError" }),
      expect.objectContaining({ event: "agents_poll_tick_failed", name: "TypeError" }),
      expect.objectContaining({ event: "agents_poll_tick_failed", name: "TypeError" }),
    ]);
    expect(logLines.join("")).not.toContain("secret");
    poller.stop();
  });

  it("keeps scheduling when the signal handler throws, logging the error name only", async () => {
    const time = new ManualTime();
    const { runs, run } = controllableRun(time);
    const logLines: string[] = [];
    const poller = new AgentsPoller({
      run,
      hasProjects: () => true,
      anyBusy: () => false,
      busyMs: 4000,
      idleMs: 15000,
      onSignal: () => {
        throw new Error("boom /secret");
      },
      log: createLogger({ dir: null, stderr: (l) => logLines.push(l) }),
      clock: time.clock,
      timers: time,
    });
    poller.start();
    await time.advance(0);
    runs[0]?.resolve({ ok: true, stdout: "[]" });
    await time.advance(15_000);
    expect(runs.map((r) => r.startedAt)).toEqual([0, 15_000]);
    expect(logLines.map((l) => JSON.parse(l))).toEqual([
      expect.objectContaining({ event: "agents_poll_apply_failed", name: "Error" }),
    ]);
    expect(logLines.join("")).not.toContain("secret");
    poller.stop();
  });

  it("requestSoon brings the next poll to max(now + 300 ms, last end + 1 s)", async () => {
    const { time, runs, poller } = setup();
    poller.start();
    await time.advance(0);
    await time.advance(300);
    runs[0]?.resolve({ ok: true, stdout: "[]" });
    await time.advance(0);
    expect(time.scheduled).toEqual([14_700]);
    // 100 ms after the poll ended: the 1 s gap after its end wins.
    await time.advance(100);
    poller.requestSoon();
    expect(time.scheduled).toEqual([900]);
    // A second request never pushes it later; the debounce from now would be later here.
    await time.advance(800);
    poller.requestSoon();
    expect(time.scheduled).toEqual([100]);
    await time.advance(100);
    expect(runs.map((r) => r.startedAt)).toEqual([0, 1300]);
    runs[1]?.resolve({ ok: true, stdout: "[]" });
    await time.advance(5000);
    // Long after the gap: now + 300 ms.
    poller.requestSoon();
    expect(time.scheduled).toEqual([300]);
    poller.stop();
  });

  it("requestSoon never delays a poll that is already due earlier", async () => {
    const { time, runs, poller } = setup({ busy: true });
    poller.start();
    await time.advance(0);
    runs[0]?.resolve({ ok: true, stdout: "[]" });
    await time.advance(3900);
    expect(time.scheduled).toEqual([100]);
    poller.requestSoon();
    expect(time.scheduled).toEqual([100]);
    poller.stop();
  });

  it("requestSoon during a poll applies when it ends, with the same bound", async () => {
    const { time, runs, poller } = setup();
    poller.start();
    await time.advance(0);
    await time.advance(100);
    poller.requestSoon();
    expect(time.scheduled).toEqual([]);
    await time.advance(400);
    runs[0]?.resolve({ ok: true, stdout: "[]" });
    await time.advance(0);
    expect(time.scheduled).toEqual([1000]);
    await time.advance(1000);
    expect(runs.map((r) => r.startedAt)).toEqual([0, 1500]);
    // Without a request the next one is back on the idle cadence.
    runs[1]?.resolve({ ok: true, stdout: "[]" });
    await time.advance(0);
    expect(time.scheduled).toEqual([15_000]);
    poller.stop();
  });

  it("passes the normal timeout to each scheduled poll", async () => {
    const time = new ManualTime();
    const timeouts: number[] = [];
    const poller = new AgentsPoller({
      run: (timeoutMs) => {
        timeouts.push(timeoutMs);
        return { result: Promise.resolve({ ok: true, stdout: "[]" }), kill() {} };
      },
      timeoutMs: 4321,
      hasProjects: () => true,
      anyBusy: () => false,
      busyMs: 4000,
      idleMs: 15000,
      onSignal: () => {},
      log: createLogger({ dir: null, stderr: () => {} }),
      clock: time.clock,
      timers: time,
    });
    poller.start();
    await time.advance(15_000);
    expect(timeouts).toEqual([4321, 4321]);
    poller.stop();
  });

  it("requestSoon is a no-op while stopped or with no project", async () => {
    const { time, poller, state } = setup({ projects: false });
    poller.requestSoon();
    expect(time.scheduled).toEqual([]);
    poller.start();
    await time.advance(0);
    expect(time.scheduled).toEqual([1000]);
    poller.requestSoon();
    expect(time.scheduled).toEqual([1000]);
    state.projects = true;
    poller.stop();
    poller.requestSoon();
    expect(time.scheduled).toEqual([]);
  });
});

describe("AgentsPoller.pollNow (reconcile)", () => {
  function setup(options: { projects?: boolean } = {}) {
    const time = new ManualTime();
    const runs: Array<{
      startedAt: number;
      timeoutMs: number;
      resolve: (r: RunResult) => void;
      killed: boolean;
    }> = [];
    const state = { projects: options.projects ?? true };
    const signals: Array<PollSignal | PollFailedSignal> = [];
    const poller = new AgentsPoller({
      run: (timeoutMs) => {
        let resolve: (r: RunResult) => void = () => {};
        const result = new Promise<RunResult>((r) => {
          resolve = r;
        });
        const entry = { startedAt: time.mono, timeoutMs, resolve, killed: false };
        runs.push(entry);
        return {
          result,
          kill() {
            entry.killed = true;
          },
        };
      },
      timeoutMs: 4000,
      hasProjects: () => state.projects,
      anyBusy: () => false,
      busyMs: 4000,
      idleMs: 15000,
      onSignal: (signal) => signals.push(signal),
      log: createLogger({ dir: null, stderr: () => {} }),
      clock: time.clock,
      timers: time,
    });
    return { time, runs, state, signals, poller };
  }

  it("before start(): polls with the given timeout, delivers and resolves with the signal; schedules nothing", async () => {
    const { time, runs, signals, poller } = setup();
    const pending = poller.pollNow(2000);
    await time.advance(0);
    expect(runs.map((r) => [r.startedAt, r.timeoutMs])).toEqual([[0, 2000]]);
    await time.advance(150);
    runs[0]?.resolve({ ok: true, stdout: JSON.stringify(ROWS) });
    const signal = await pending;
    expect(signal).toMatchObject({ kind: "poll", rows: ROWS, startedAt: { mono: 0 } });
    expect(signals).toEqual([signal]);
    expect(time.scheduled).toEqual([]);
  });

  it("a failure is delivered as pollFailed (it counts towards agentsPoll)", async () => {
    const { time, runs, signals, poller } = setup();
    const pending = poller.pollNow(2000);
    await time.advance(2000);
    runs[0]?.resolve({ ok: false, reason: "timeout" });
    expect(await pending).toMatchObject({ kind: "pollFailed", reason: "timeout" });
    expect(signals.map((s) => s.kind)).toEqual(["pollFailed"]);
  });

  it("start() after a pollNow waits for the normal cadence from that poll's start", async () => {
    const { time, runs, poller } = setup();
    const pending = poller.pollNow(2000);
    await time.advance(100);
    runs[0]?.resolve({ ok: true, stdout: "[]" });
    await pending;
    await time.advance(400);
    poller.start();
    expect(time.scheduled).toEqual([14_500]);
    await time.advance(14_500);
    expect(runs.map((r) => [r.startedAt, r.timeoutMs])).toEqual([
      [0, 2000],
      [15_000, 4000],
    ]);
    poller.stop();
  });

  it("kills an in-flight child, ignores its result, clears the timer and reschedules", async () => {
    const { time, runs, signals, poller } = setup();
    poller.start();
    await time.advance(0);
    expect(runs).toHaveLength(1);
    await time.advance(200);
    const pending = poller.pollNow(2000);
    expect(runs[0]?.killed).toBe(true);
    runs[0]?.resolve({ ok: true, stdout: JSON.stringify(ROWS) });
    await time.advance(100);
    expect(signals).toEqual([]);
    runs[1]?.resolve({ ok: true, stdout: "[]" });
    expect(await pending).toMatchObject({ kind: "poll", rows: [], startedAt: { mono: 200 } });
    expect(signals).toHaveLength(1);
    // The next poll is due 15 s after the pollNow's start, exactly once.
    expect(time.scheduled).toEqual([14_900]);
    poller.stop();
  });

  it("a pending timer is replaced by the pollNow's cadence", async () => {
    const { time, runs, poller } = setup();
    poller.start();
    await time.advance(0);
    runs[0]?.resolve({ ok: true, stdout: "[]" });
    await time.advance(5000);
    expect(time.scheduled).toEqual([10_000]);
    const pending = poller.pollNow(2000);
    expect(time.scheduled).toEqual([]);
    runs[1]?.resolve({ ok: true, stdout: "[]" });
    await pending;
    expect(time.scheduled).toEqual([15_000]);
    poller.stop();
  });

  it("returns null with no project, and after stop() (child killed, result ignored)", async () => {
    const { time, runs, signals, poller, state } = setup({ projects: false });
    expect(await poller.pollNow(2000)).toBeNull();
    expect(runs).toHaveLength(0);
    state.projects = true;
    poller.start();
    await time.advance(0);
    const pending = poller.pollNow(2000);
    poller.stop();
    expect(runs[1]?.killed).toBe(true);
    runs[1]?.resolve({ ok: true, stdout: "[]" });
    expect(await pending).toBeNull();
    expect(await poller.pollNow(2000)).toBeNull();
    expect(runs).toHaveLength(2);
    expect(signals).toEqual([]);
    expect(time.scheduled).toEqual([]);
  });

  it("lastRowKeys: set on every parsed poll (pollNow and scheduled), kept on a failure", async () => {
    const { time, runs, poller } = setup();
    expect(poller.lastRowKeys).toBeNull();
    const pending = poller.pollNow(2000);
    await time.advance(100);
    runs[0]?.resolve({ ok: true, stdout: JSON.stringify(ROWS), cpuMs: null });
    await pending;
    expect(poller.lastRowKeys).toEqual({
      at: time.wall,
      keySets: [["cwd", "kind", "name", "pid", "sessionId", "startedAt", "status"]],
    });
    expect(JSON.stringify(poller.lastRowKeys)).not.toContain("secret title");
    poller.start();
    await time.advance(14_900);
    runs[1]?.resolve({ ok: true, stdout: JSON.stringify([{ cwd: "/w", extra: 1 }]), cpuMs: null });
    await time.advance(0);
    expect(poller.lastRowKeys?.keySets).toEqual([["cwd", "extra"]]);
    await time.advance(15_000);
    runs[2]?.resolve({ ok: true, stdout: "not json", cpuMs: null });
    await time.advance(0);
    expect(poller.lastRowKeys?.keySets).toEqual([["cwd", "extra"]]);
    await time.advance(15_000);
    runs[3]?.resolve({ ok: true, stdout: "[]", cpuMs: null });
    await time.advance(0);
    expect(poller.lastRowKeys?.keySets).toEqual([]);
    poller.stop();
  });
});

describe("parseTimeOutput", () => {
  it("sums the last user and sys lines in ms, ignoring the child's own stderr", () => {
    expect(parseTimeOutput("real 0.11\nuser 0.08\nsys 0.04\n")).toBe(120);
    expect(parseTimeOutput("user 9.99 from the child\nreal 1.00\nuser 0.50\nsys 0.25\n")).toBe(750);
    expect(parseTimeOutput("user 1.00\nsys 1.00\nreal 0.10\nuser 0.10\nsys 0.00\n")).toBe(100);
  });

  it("is null when a part is missing or unparsable", () => {
    expect(parseTimeOutput("")).toBeNull();
    expect(parseTimeOutput("real 0.11\nuser 0.08\n")).toBeNull();
    expect(parseTimeOutput("user abc\nsys 0.01\n")).toBeNull();
  });
});

describe("AgentsPoller metrics seams", () => {
  it("carries the previous attempt's start and reports every finished child to onRun", async () => {
    const time = new ManualTime();
    const { runs, run } = controllableRun(time);
    const signals: Array<PollSignal | PollFailedSignal> = [];
    const cpu: Array<number | null> = [];
    const poller = new AgentsPoller({
      run,
      hasProjects: () => true,
      anyBusy: () => false,
      busyMs: 4000,
      idleMs: 15000,
      onSignal: (signal) => signals.push(signal),
      onRun: (cpuMs) => cpu.push(cpuMs),
      log: createLogger({ dir: null, stderr: () => {} }),
      clock: time.clock,
      timers: time,
    });
    poller.start();
    await time.advance(0);
    runs[0]?.resolve({ ok: true, stdout: "[]", cpuMs: 120 });
    await time.advance(15_000);
    runs[1]?.resolve({ ok: false, reason: "exit", code: "1", cpuMs: null });
    await time.advance(1000);
    // A pollNow kills the in-flight child: its late result still counts as a run.
    await time.advance(14_500);
    const pending = poller.pollNow(2000);
    runs[2]?.resolve({ ok: true, stdout: "[]", cpuMs: 80 });
    runs[3]?.resolve({ ok: true, stdout: "[]", cpuMs: 90 });
    await pending;
    poller.stop();
    expect(
      signals.map((s) => [s.kind, s.startedAt.mono, s.previousStartedAt?.mono ?? null]),
    ).toEqual([
      ["poll", 0, null],
      ["pollFailed", 15_000, 0],
      ["poll", 30_500, 30_000],
    ]);
    expect(cpu).toEqual([120, null, 80, 90]);
  });
});
