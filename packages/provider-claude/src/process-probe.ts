/**
 * Process liveness through `kill(pid, 0)` (AD-3, rows X1 and X2). Every 10 s it probes the
 * PIDs of live sessions and hands the result to the roster as a `probe` signal, then samples
 * each live session's process-tree CPU time with one `ps -A -o pid=,ppid=,time=,etime=` (story
 * 1.8, for E04). CPU numbers stay in this object's memory: never in a signal, the API or the store.
 */
import { execFile } from "node:child_process";
import {
  type Clock,
  stampOf,
  systemClock,
  systemTimers,
  type Timers,
} from "@agent-hub/core/internal/domain/clock";
import type { Logger } from "@agent-hub/core/internal/log";
import type { ProbeSignal } from "./signals.ts";

export const PROBE_INTERVAL_MS = 10_000;
export const PS_TIMEOUT_MS = 5000;
const PS_MAX_BUFFER = 8 * 1024 * 1024;

/** One `ps` row. */
export interface PsRow {
  pid: number;
  ppid: number;
  cpuMs: number;
  /** Elapsed time since the process started (`etime`), whole seconds in ms; null when absent. */
  elapsedMs: number | null;
}

/**
 * A `ps` `time` value (`[d-][h:]m:s[.ff]`, e.g. `0:07.90`, `113:50.02`, `1:02:03.45`,
 * `2-01:00:00`) in milliseconds; null when it does not parse.
 */
export function parsePsTime(value: string): number | null {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)(?:\.(\d+))?$/.exec(value.trim());
  if (!match) return null;
  const [, days, hours, minutes, seconds, fraction] = match;
  const ms = fraction === undefined ? 0 : Math.round(Number(`0.${fraction}`) * 1000);
  return (
    (((Number(days ?? 0) * 24 + Number(hours ?? 0)) * 60 + Number(minutes)) * 60 +
      Number(seconds)) *
      1000 +
    ms
  );
}

/**
 * Rows of `ps -A -o pid=,ppid=,time=,etime=` (`etime` is optional: three columns parse with a
 * null `elapsedMs`); lines that do not parse are skipped.
 */
export function parsePs(stdout: string): PsRow[] {
  const rows: PsRow[] = [];
  for (const line of stdout.split("\n")) {
    const parts = line.trim().split(/\s+/);
    if (parts.length !== 3 && parts.length !== 4) continue;
    const pid = Number(parts[0]);
    const ppid = Number(parts[1]);
    const cpuMs = parsePsTime(parts[2] ?? "");
    if (!Number.isInteger(pid) || !Number.isInteger(ppid) || cpuMs === null) continue;
    const elapsedMs = parts.length === 4 ? parsePsTime(parts[3] ?? "") : null;
    rows.push({ pid, ppid, cpuMs, elapsedMs });
  }
  return rows;
}

/**
 * CPU ms of each of `pids` plus all its descendants (by `ppid`; cycle-safe). A PID that `ps`
 * did not list is absent from the result.
 */
export function treeCpu(rows: readonly PsRow[], pids: Iterable<number>): Map<number, number> {
  const cpu = new Map<number, number>();
  const children = new Map<number, number[]>();
  for (const row of rows) {
    cpu.set(row.pid, row.cpuMs);
    if (row.ppid === row.pid) continue;
    const list = children.get(row.ppid);
    if (list) list.push(row.pid);
    else children.set(row.ppid, [row.pid]);
  }
  const result = new Map<number, number>();
  for (const pid of pids) {
    if (!cpu.has(pid) || result.has(pid)) continue;
    let total = 0;
    const seen = new Set<number>();
    const stack = [pid];
    while (stack.length > 0) {
      const next = stack.pop() as number;
      if (seen.has(next)) continue;
      seen.add(next);
      total += cpu.get(next) ?? 0;
      for (const child of children.get(next) ?? []) stack.push(child);
    }
    result.set(pid, total);
  }
  return result;
}

export type PsResult = { ok: true; stdout: string } | { ok: false; code: string };

/** Runs `ps -A -o pid=,ppid=,time=,etime=` once, killed at `timeoutMs`. Never throws. */
export function runPs(timeoutMs = PS_TIMEOUT_MS): Promise<PsResult> {
  return new Promise((resolve) => {
    try {
      execFile(
        "ps",
        ["-A", "-o", "pid=,ppid=,time=,etime="],
        {
          encoding: "utf8",
          timeout: timeoutMs,
          killSignal: "SIGKILL",
          maxBuffer: PS_MAX_BUFFER,
        },
        (error, stdout) => {
          if (!error) {
            resolve({ ok: true, stdout });
            return;
          }
          const err = error as NodeJS.ErrnoException & { killed?: boolean; signal?: string };
          if (err.killed) resolve({ ok: false, code: "timeout" });
          else resolve({ ok: false, code: String(err.code ?? err.signal ?? "unknown") });
        },
      );
    } catch (error) {
      resolve({ ok: false, code: String((error as NodeJS.ErrnoException).code ?? "unknown") });
    }
  });
}

/**
 * True when a process with `pid` exists: signal 0 succeeds, or fails with EPERM (it exists but
 * belongs to someone else). ESRCH, or a PID that is not a positive integer, is dead. PIDs 0
 * and below are refused before the call: they address process groups, not one process.
 */
export function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export interface ProcessProbeOptions {
  /** PIDs of the live sessions to probe. */
  livePids: () => readonly number[];
  onSignal: (signal: ProbeSignal) => void;
  /** A tick that throws is reported here and the schedule goes on. */
  onError?: (error: unknown) => void;
  isAlive?: (pid: number) => boolean;
  /** Runs `ps` once (tests inject a fake). */
  runPs?: () => Promise<PsResult>;
  /**
   * Gets every parsed row of each successful sample with its wall time (E04: per-tool CPU).
   * The same single `ps` call; a throwing listener is logged and never breaks the sample.
   */
  onSample?: (rows: readonly PsRow[], sampledAtWall: number) => void;
  log?: Logger;
  intervalMs?: number;
  clock?: Clock;
  timers?: Timers;
}

export class ProcessProbe {
  private readonly options: ProcessProbeOptions;
  private readonly timers: Timers;
  private timer: unknown = null;
  private stopped = true;
  /** Process-tree CPU ms per live session PID, from the last successful sample. */
  private cpu = new Map<number, number>();
  private sampling: Promise<void> | null = null;
  /** Wall time of the last successful sample; null before the first. */
  cpuSampledAt: number | null = null;

  constructor(options: ProcessProbeOptions) {
    this.options = options;
    this.timers = options.timers ?? systemTimers;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.schedule();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
  }

  /** Probes now and returns the signal (also delivered to `onSignal`). */
  tick(): ProbeSignal {
    const probe = this.options.isAlive ?? isAlive;
    const alive = new Map<number, boolean>();
    for (const pid of this.options.livePids()) {
      if (!alive.has(pid)) alive.set(pid, probe(pid));
    }
    const signal: ProbeSignal = {
      kind: "probe",
      alive,
      at: stampOf(this.options.clock ?? systemClock),
    };
    this.options.onSignal(signal);
    return signal;
  }

  /**
   * Samples the process-tree CPU of every live session with one `ps` call (single-flight; a
   * call during a sample joins it). Skipped while no session is live. On a `ps` failure the
   * previous sample is kept and `ps_failed {code}` is logged.
   */
  sampleCpu(): Promise<void> {
    if (this.sampling) return this.sampling;
    let pids: number[];
    try {
      pids = [...new Set(this.options.livePids())];
    } catch (error) {
      return Promise.reject(error);
    }
    if (pids.length === 0) {
      // No live session: forget the last sample so no stale PID keeps a value.
      this.cpu = new Map();
      return Promise.resolve();
    }
    const run = this.sample(pids).finally(() => {
      this.sampling = null;
    });
    this.sampling = run;
    return run;
  }

  /** CPU ms of `pid` and all its descendants at the last sample, or null when not sampled. */
  treeCpuMs(pid: number): number | null {
    return this.cpu.get(pid) ?? null;
  }

  private async sample(pids: number[]): Promise<void> {
    // The sample's wall time is taken before `ps` runs: processes start relative to that moment.
    const sampledAt = (this.options.clock ?? systemClock).wall();
    const result = await (this.options.runPs ?? runPs)();
    if (!result.ok) {
      this.options.log?.warn("ps_failed", { code: result.code });
      return;
    }
    const rows = parsePs(result.stdout);
    this.cpu = treeCpu(rows, pids);
    this.cpuSampledAt = sampledAt;
    try {
      this.options.onSample?.(rows, this.cpuSampledAt);
    } catch (error) {
      this.options.log?.error("probe_sample_listener_failed", {
        name: error instanceof Error ? error.name : "unknown",
      });
    }
  }

  private schedule(): void {
    if (this.stopped) return;
    this.timer = this.timers.set(() => {
      this.timer = null;
      try {
        this.tick();
      } catch (error) {
        this.options.onError?.(error);
      }
      this.sampleCpu().catch((error: unknown) => this.options.onError?.(error));
      this.schedule();
    }, this.options.intervalMs ?? PROBE_INTERVAL_MS);
  }
}
