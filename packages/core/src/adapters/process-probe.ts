/**
 * Process liveness through `kill(pid, 0)` (AD-3, rows X1 and X2). Every 10 s it probes the
 * PIDs of live sessions and hands the result to the roster as a `probe` signal. Story 1.8 adds
 * the `ps` process-tree CPU sampling to this adapter.
 */
import {
  type Clock,
  type ProbeSignal,
  stampOf,
  systemClock,
  systemTimers,
  type Timers,
} from "../domain/signals.ts";

export const PROBE_INTERVAL_MS = 10_000;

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
  intervalMs?: number;
  clock?: Clock;
  timers?: Timers;
}

export class ProcessProbe {
  private readonly options: ProcessProbeOptions;
  private readonly timers: Timers;
  private timer: unknown = null;
  private stopped = true;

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

  private schedule(): void {
    if (this.stopped) return;
    this.timer = this.timers.set(() => {
      this.timer = null;
      try {
        this.tick();
      } catch (error) {
        this.options.onError?.(error);
      }
      this.schedule();
    }, this.options.intervalMs ?? PROBE_INTERVAL_MS);
  }
}
