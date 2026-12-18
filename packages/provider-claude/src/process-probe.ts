/**
 * Process liveness through `kill(pid, 0)` (AD-3, rows X1 and X2). Every 10 s it probes the
 * PIDs of live sessions and hands the result to the roster as a `probe` signal, then samples
 * each live session's process-tree CPU time with one `ps -A -o pid=,ppid=,time=,etime=` (story
 * 1.8, for E04). CPU numbers stay in this object's memory: never in a signal, the API or the store.
 */
import {
  type Clock,
  stampOf,
  systemClock,
  systemTimers,
  type Timers,
} from "@agent-hub/core/internal/domain/clock";
import type { Logger } from "@agent-hub/core/internal/log";
import {
  createProcessTable,
  type ProcessRow,
  type ProcessTable,
  PS_TIMEOUT_MS,
  type PsResult,
  parsePs,
  parsePsTime,
  runPs,
} from "@agent-hub/platform/process";
import type { ProbeSignal } from "./signals.ts";

export const PROBE_INTERVAL_MS = 10_000;
export { PS_TIMEOUT_MS };

/** One `ps` row (the platform package's process-table row). */
export type PsRow = ProcessRow;

export { parsePs, parsePsTime, runPs };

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

export type { PsResult };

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
  /** The process table to sample (default: this OS's; a `runPs` builds a darwin one). */
  table?: ProcessTable;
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
  private table: ProcessTable;
  private ownsTable = false;
  private tableClosed = false;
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
    if (options.table) this.table = options.table;
    else {
      this.table = this.buildOwnTable();
      this.ownsTable = true;
    }
  }

  private buildOwnTable(): ProcessTable {
    const run = this.options.runPs;
    return run
      ? createProcessTable({ platform: "darwin", runPs: () => run() })
      : createProcessTable();
  }

  start(): void {
    if (!this.stopped) return;
    if (this.tableClosed) {
      // A restart after `stop()` needs a fresh table (the old one is closed for good).
      this.table = this.buildOwnTable();
      this.tableClosed = false;
    }
    this.stopped = false;
    this.schedule();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
    if (this.ownsTable) {
      this.table.close();
      this.tableClosed = true;
    }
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
    const result = await this.table.snapshot();
    if (!result.ok) {
      if (this.stopped && result.code === "closed") return;
      this.options.log?.warn("ps_failed", { code: result.code });
      return;
    }
    const rows = result.rows;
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
