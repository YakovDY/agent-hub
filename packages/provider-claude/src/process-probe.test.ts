import { spawnSync } from "node:child_process";
import { createLogger } from "@agent-hub/core/internal/log";
import { describe, expect, it, vi } from "vitest";

const created = vi.hoisted(() => [] as { closed: number }[]);
vi.mock("@agent-hub/platform/process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@agent-hub/platform/process")>();
  return {
    ...actual,
    createProcessTable: (...args: Parameters<typeof actual.createProcessTable>) => {
      const real = actual.createProcessTable(...args);
      const entry = { closed: 0 };
      created.push(entry);
      return {
        snapshot: () => real.snapshot(),
        close() {
          entry.closed++;
          real.close();
        },
      };
    },
  };
});

import {
  isAlive,
  ProcessProbe,
  type PsResult,
  parsePs,
  parsePsTime,
  runPs,
  treeCpu,
} from "./process-probe.ts";
import type { ProbeSignal } from "./signals.ts";

describe("process probe", () => {
  it("isAlive: this process is alive, an exited child is dead, PIDs ≤ 0 are refused", () => {
    expect(isAlive(process.pid)).toBe(true);
    const child = spawnSync("/usr/bin/true");
    expect(child.pid).toBeGreaterThan(0);
    expect(isAlive(child.pid ?? 0)).toBe(false);
    expect(isAlive(0)).toBe(false);
    expect(isAlive(-1)).toBe(false);
    expect(isAlive(1.5)).toBe(false);
  });

  it("isAlive: a process of another user (EPERM) counts as alive", () => {
    expect(isAlive(1)).toBe(true);
  });

  it("probes each live PID once per tick and delivers a probe signal", () => {
    const signals: ProbeSignal[] = [];
    const probed: number[] = [];
    const probe = new ProcessProbe({
      livePids: () => [10, 11, 10],
      isAlive: (pid) => {
        probed.push(pid);
        return pid === 10;
      },
      onSignal: (signal) => signals.push(signal),
    });
    probe.tick();
    expect(probed).toEqual([10, 11]);
    expect(signals[0]?.alive).toEqual(
      new Map([
        [10, true],
        [11, false],
      ]),
    );
  });
});

describe("process probe: process-tree CPU (story 1.8)", () => {
  it("parsePsTime reads [d-][h:]m:s[.ff]", () => {
    expect(parsePsTime("0:07.90")).toBe(7900);
    expect(parsePsTime("113:50.02")).toBe(113 * 60_000 + 50_020);
    expect(parsePsTime("1:02:03.45")).toBe(3_723_450);
    expect(parsePsTime("2-01:00:00")).toBe(2 * 86_400_000 + 3_600_000);
    expect(parsePsTime(" 0:00.00 ")).toBe(0);
    expect(parsePsTime("abc")).toBeNull();
    expect(parsePsTime("")).toBeNull();
  });

  it("treeCpu sums a PID and all its descendants, ignores unrelated processes, survives cycles", () => {
    const rows = parsePs(
      [
        "    1     0   9:00.00",
        "  100     1   0:01.00",
        "  101   100   0:02.00",
        "  102   101   0:03.00",
        "  200     1   0:50.00",
        "  300   301   0:01.00",
        "  301   300   0:01.00",
        "garbage line",
      ].join("\n"),
    );
    expect(rows).toHaveLength(7);
    const cpu = treeCpu(rows, [100, 101, 300, 999]);
    expect(cpu.get(100)).toBe(6000);
    expect(cpu.get(101)).toBe(5000);
    expect(cpu.get(300)).toBe(2000);
    expect(cpu.has(999)).toBe(false);
  });

  it("sampleCpu makes one ps call, fills treeCpuMs, and keeps the last sample when ps fails", async () => {
    const stdout = ["  10     1   0:01.50", "  11    10   0:00.50", "  20     1   0:09.00"].join(
      "\n",
    );
    const results: PsResult[] = [
      { ok: true, stdout },
      { ok: false, code: "timeout" },
    ];
    let runs = 0;
    const logLines: string[] = [];
    const probe = new ProcessProbe({
      livePids: () => [10, 20, 10],
      onSignal: () => {},
      runPs: async () => {
        runs += 1;
        return results.shift() ?? { ok: false, code: "unknown" };
      },
      log: createLogger({ dir: null, mirrorToStderr: true, stderr: (l) => logLines.push(l) }),
    });
    expect(probe.treeCpuMs(10)).toBeNull();
    const first = probe.sampleCpu();
    expect(probe.sampleCpu()).toBe(first); // single-flight
    await first;
    expect(runs).toBe(1);
    expect(probe.treeCpuMs(10)).toBe(2000);
    expect(probe.treeCpuMs(20)).toBe(9000);
    expect(probe.treeCpuMs(11)).toBeNull();
    expect(probe.cpuSampledAt).not.toBeNull();

    await probe.sampleCpu();
    expect(runs).toBe(2);
    expect(probe.treeCpuMs(10)).toBe(2000);
    expect(logLines.join("")).toContain('"event":"ps_failed","code":"timeout"');
  });

  it("sampleCpu is skipped while no session is live and forgets the last sample", async () => {
    let runs = 0;
    let live = [10];
    const probe = new ProcessProbe({
      livePids: () => live,
      onSignal: () => {},
      runPs: async () => {
        runs += 1;
        return { ok: true, stdout: "  10     1   0:01.00\n" };
      },
    });
    await probe.sampleCpu();
    expect(runs).toBe(1);
    expect(probe.treeCpuMs(10)).toBe(1000);
    live = [];
    await probe.sampleCpu();
    expect(runs).toBe(1);
    expect(probe.treeCpuMs(10)).toBeNull();
  });

  it("the 10 s tick probes, then samples CPU once", async () => {
    const timers: Array<() => void> = [];
    let runs = 0;
    const signals: ProbeSignal[] = [];
    const probe = new ProcessProbe({
      livePids: () => [process.pid],
      onSignal: (signal) => signals.push(signal),
      runPs: async () => {
        runs += 1;
        return { ok: true, stdout: `${process.pid} 1 0:01.00\n` };
      },
      timers: {
        set: (fn) => {
          timers.push(fn);
          return timers.length;
        },
        clear: () => {},
      },
    });
    probe.start();
    timers.shift()?.();
    await new Promise((resolve) => setImmediate(resolve));
    expect(signals).toHaveLength(1);
    expect(runs).toBe(1);
    expect(probe.treeCpuMs(process.pid)).toBe(1000);
    probe.stop();
  });

  it("req 9: etime parses ([[dd-]hh:]mm:ss) into elapsedMs, three columns leave it null", () => {
    const rows = parsePs(
      [
        "  10     1   0:01.50       00:07",
        "  11    10   0:00.50    03:05:09",
        "  12    10   0:00.50 2-01:00:00",
        "  13    10   0:00.50",
        "  14    10   0:00.50 junk",
      ].join("\n"),
    );
    expect(rows.map((r) => [r.pid, r.elapsedMs])).toEqual([
      [10, 7000],
      [11, (3 * 3600 + 5 * 60 + 9) * 1000],
      [12, 2 * 86_400_000 + 3_600_000],
      [13, null],
      [14, null],
    ]);
    // treeCpu is unchanged by the new column.
    expect(treeCpu(rows, [10]).get(10)).toBe(1500 + 500 + 500 + 500 + 500);
  });

  it("req 9: onSample gets the rows and the sample's wall time from the one ps call", async () => {
    const seen: Array<{ pids: number[]; at: number }> = [];
    let runs = 0;
    const probe = new ProcessProbe({
      livePids: () => [10],
      onSignal: () => {},
      runPs: async () => {
        runs += 1;
        return { ok: true, stdout: "  10     1   0:01.50       00:07\n  11    10   0:00.50 00:03" };
      },
      onSample: (rows, at) => seen.push({ pids: rows.map((r) => r.pid), at }),
      clock: { wall: () => 1234, mono: () => 0 },
    });
    await probe.sampleCpu();
    expect(runs).toBe(1);
    expect(seen).toEqual([{ pids: [10, 11], at: 1234 }]);
  });

  it("L4: the sample's wall time is taken before ps runs", async () => {
    let now = 1000;
    const seen: number[] = [];
    const probe = new ProcessProbe({
      livePids: () => [10],
      onSignal: () => {},
      runPs: async () => {
        now += 700; // ps takes time
        return { ok: true, stdout: "  10     1   0:01.50       00:07" };
      },
      onSample: (_rows, at) => seen.push(at),
      clock: { wall: () => now, mono: () => 0 },
    });
    await probe.sampleCpu();
    expect(seen).toEqual([1000]);
  });

  it("req 9: a throwing onSample listener is logged and the sample still lands", async () => {
    const logLines: string[] = [];
    const probe = new ProcessProbe({
      livePids: () => [10],
      onSignal: () => {},
      runPs: async () => ({ ok: true, stdout: "  10     1   0:01.50 00:07" }),
      onSample: () => {
        throw new Error("boom");
      },
      log: createLogger({ dir: null, mirrorToStderr: true, stderr: (l) => logLines.push(l) }),
    });
    await probe.sampleCpu();
    expect(probe.treeCpuMs(10)).toBe(1500);
    expect(logLines.join("")).toContain("probe_sample_listener_failed");
  });

  it("runPs runs the real ps once and its output parses", async () => {
    const result = await runPs();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const rows = parsePs(result.stdout);
    expect(rows.find((row) => row.pid === process.pid)?.elapsedMs).not.toBeNull();
    expect(rows.some((row) => row.pid === process.pid)).toBe(true);
    expect(treeCpu(rows, [process.pid]).get(process.pid)).toBeGreaterThanOrEqual(0);
  });

  it("X5: stop() closes a table the probe built (and rebuilds on start), not one it was given", () => {
    const given = {
      closed: 0,
      snapshot: async () => ({ ok: true as const, rows: [] }),
      close() {
        given.closed++;
      },
    };
    const a = new ProcessProbe({ livePids: () => [], onSignal: () => {}, table: given });
    a.start();
    a.stop();
    expect(given.closed).toBe(0);

    created.length = 0;
    const b = new ProcessProbe({
      livePids: () => [],
      onSignal: () => {},
      runPs: async () => ({ ok: true, stdout: "" }),
    });
    expect(created).toHaveLength(1);
    b.start();
    b.stop();
    expect(created[0]?.closed).toBe(1);
    b.start();
    expect(created).toHaveLength(2);
    b.stop();
    expect(created[1]?.closed).toBe(1);
  });

  it("X5: a table result feeds the CPU sample", async () => {
    const table = {
      snapshot: async () => ({
        ok: true as const,
        rows: [{ pid: 7, ppid: 1, cpuMs: 1500, elapsedMs: 9000 }],
      }),
      close() {},
    };
    const probe = new ProcessProbe({ livePids: () => [7], onSignal: () => {}, table });
    await probe.sampleCpu();
    expect(probe.treeCpuMs(7)).toBe(1500);
  });
});
