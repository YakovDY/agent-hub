/**
 * The `claude agents --json` poller (AD-4 amended, AD-25). One poll in flight at a time; the
 * next starts `pollBusyMs` after the last one started while any session is working or
 * waiting, else `pollIdleMs`. Attention hooks bring it forward through `requestSoon` to
 * `max(now + pollDebounceMs, last poll end + pollMinGapMs)`, never later than already due.
 * No poll runs while no project is registered. Raw stdout and stderr are never logged: the
 * output lists every session on the Mac.
 *
 * `pollNow` (the reconcile, story 1.7) runs one poll at once with its own timeout through the
 * same delivery path, before `start()` too; the schedule then continues from its start.
 */
import { execFile } from "node:child_process";
import {
  type Clock,
  type PollFailedSignal,
  type PollFailure,
  type PollSignal,
  type Stamp,
  stampOf,
  systemClock,
  systemTimers,
  type Timers,
} from "../../domain/signals.ts";
import type { Logger } from "../../log.ts";
import { parseAgentsJson } from "./row.ts";

/** Stdout above this fails the poll (`output_too_large`). */
export const AGENTS_MAX_BUFFER = 16 * 1024 * 1024;

export type RunResult =
  | { ok: true; stdout: string }
  | {
      ok: false;
      reason: Extract<PollFailure, "timeout" | "exit" | "spawn" | "output_too_large">;
      code?: string;
    };

export interface RunHandle {
  result: Promise<RunResult>;
  /** Kills the child (shutdown); the result is then ignored. */
  kill(): void;
}

/**
 * Runs `<claudeBin> agents --json` once. The child is killed with SIGKILL at `timeoutMs`.
 */
export function runAgentsJson(claudeBin: string, timeoutMs: number): RunHandle {
  let timedOut = false;
  let child: ReturnType<typeof execFile> | null = null;
  const result = new Promise<RunResult>((resolve) => {
    const timer = setTimeout(() => {
      timedOut = true;
      child?.kill("SIGKILL");
    }, timeoutMs);
    try {
      child = execFile(
        claudeBin,
        ["agents", "--json"],
        {
          encoding: "utf8",
          maxBuffer: AGENTS_MAX_BUFFER,
          killSignal: "SIGKILL",
          windowsHide: true,
        },
        (error, stdout) => {
          clearTimeout(timer);
          if (!error) {
            resolve({ ok: true, stdout });
            return;
          }
          const err = error as NodeJS.ErrnoException & { code?: string | number; signal?: string };
          if (timedOut) resolve({ ok: false, reason: "timeout" });
          else if (err.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
            resolve({ ok: false, reason: "output_too_large" });
          } else if (typeof err.code === "number") {
            resolve({ ok: false, reason: "exit", code: String(err.code) });
          } else if (typeof err.code === "string") {
            resolve({ ok: false, reason: "spawn", code: err.code });
          } else {
            resolve({ ok: false, reason: "exit", code: err.signal ?? "unknown" });
          }
        },
      );
      child.stdin?.end();
    } catch (error) {
      clearTimeout(timer);
      resolve({
        ok: false,
        reason: "spawn",
        code: String((error as NodeJS.ErrnoException).code ?? "unknown"),
      });
    }
  });
  return {
    result,
    kill() {
      child?.kill("SIGKILL");
    },
  };
}

/** The normal poll's timeout when `timeoutMs` is not given (`pollTimeoutMs`). */
export const DEFAULT_POLL_TIMEOUT_MS = 4000;

export interface AgentsPollerOptions {
  /** Starts one `agents --json` child killed at `timeoutMs`. */
  run: (timeoutMs: number) => RunHandle;
  /** Timeout of a scheduled poll (`pollTimeoutMs`, default 4000). */
  timeoutMs?: number;
  /** False while no project is registered: nothing could be admitted, so no poll runs. */
  hasProjects: () => boolean;
  /** Any registered session working or waiting (read when scheduling the next poll). */
  anyBusy: () => boolean;
  busyMs: number;
  idleMs: number;
  /** `requestSoon`: the earliest delay from the request (`pollDebounceMs`, default 300). */
  debounceMs?: number;
  /** `requestSoon`: the least gap after the last poll's end (`pollMinGapMs`, default 1000). */
  minGapMs?: number;
  /** How soon to look again while no project is registered. */
  noProjectRecheckMs?: number;
  /** Receives every poll result; the roster sink applies and commits it. */
  onSignal: (signal: PollSignal | PollFailedSignal) => void;
  log: Logger;
  clock?: Clock;
  timers?: Timers;
}

export class AgentsPoller {
  private readonly options: AgentsPollerOptions;
  private readonly clock: Clock;
  private readonly timers: Timers;
  private timer: unknown = null;
  /** Monotonic time the pending timer fires; null when none is pending. */
  private dueMono: number | null = null;
  /** Monotonic end of the last poll attempt (null before the first). */
  private lastEndMono: number | null = null;
  /** A `requestSoon` arrived while a poll was in flight: honour it when the poll ends. */
  private soonAfterFlight = false;
  private inFlight: RunHandle | null = null;
  private stopped = true;
  /** `start()` ran at least once: `pollNow` after a `stop()` does nothing. */
  private startedOnce = false;
  /** Monotonic start of the last poll attempt (null before the first). */
  private lastStartMono: number | null = null;

  constructor(options: AgentsPollerOptions) {
    this.options = options;
    this.clock = options.clock ?? systemClock;
    this.timers = options.timers ?? systemTimers;
  }

  /** True while a poll child runs. */
  get polling(): boolean {
    return this.inFlight !== null;
  }

  /**
   * Starts polling: the first poll runs on the next timer turn, or, after a `pollNow`, at the
   * normal cadence from that poll's start (when it is still in flight, from its end).
   */
  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.startedOnce = true;
    if (this.inFlight) return;
    if (this.lastStartMono === null) this.schedule(0);
    else this.scheduleNext(this.lastStartMono);
  }

  /**
   * One poll now with `timeoutMs` (the reconcile). It kills an in-flight child (whose result is
   * then ignored) and the pending timer, delivers through `onSignal` like any poll (so a failure
   * counts towards `agentsPoll=failing`) and resolves with the signal it delivered. Null when no
   * project is registered, when the poller was stopped after a `start()`, or when a `stop()` or
   * another `pollNow` superseded it. Once started, the next poll follows at the normal cadence.
   */
  async pollNow(timeoutMs: number): Promise<PollSignal | PollFailedSignal | null> {
    if (this.stopped && this.startedOnce) return null;
    try {
      if (!this.options.hasProjects()) return null;
    } catch (error) {
      this.logFailure("agents_poll_tick_failed", error);
      return null;
    }
    this.inFlight?.kill();
    this.inFlight = null;
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
    this.dueMono = null;
    const startedAt = stampOf(this.clock);
    this.lastStartMono = startedAt.mono;
    let signal: PollSignal | PollFailedSignal | null = null;
    try {
      const handle = this.options.run(timeoutMs);
      this.inFlight = handle;
      const result = await handle.result;
      if (this.inFlight !== handle) return null;
      this.inFlight = null;
      signal = this.deliver(result, startedAt, stampOf(this.clock));
    } catch (error) {
      this.inFlight = null;
      this.logFailure("agents_poll_tick_failed", error);
    }
    this.lastEndMono = this.clock.mono();
    if (!this.stopped) this.scheduleNext(startedAt.mono);
    return signal;
  }

  /** Stops scheduling and kills an in-flight child; its result is ignored. */
  stop(): void {
    this.stopped = true;
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
    this.dueMono = null;
    this.soonAfterFlight = false;
    this.inFlight?.kill();
    this.inFlight = null;
  }

  /**
   * Brings the next poll forward (H7 `AskUserQuestion`, H10, H11, H13): due at
   * `max(now + debounceMs, lastEnd + minGapMs)`, and only when that is earlier than the poll
   * already due. While a poll runs, the request is applied when it ends. A no-op while stopped
   * or while no project is registered.
   */
  requestSoon(): void {
    if (this.stopped) return;
    try {
      if (!this.options.hasProjects()) return;
    } catch {
      return;
    }
    if (this.inFlight) {
      this.soonAfterFlight = true;
      return;
    }
    const due = this.soonDue();
    if (this.dueMono !== null && this.dueMono <= due) return;
    this.schedule(due - this.clock.mono());
  }

  private soonDue(): number {
    const now = this.clock.mono();
    const debounced = now + (this.options.debounceMs ?? 300);
    const gap =
      this.lastEndMono === null ? debounced : this.lastEndMono + (this.options.minGapMs ?? 1000);
    return Math.max(debounced, gap);
  }

  private schedule(ms: number): void {
    if (this.stopped) return;
    if (this.timer !== null) this.timers.clear(this.timer);
    const delay = Math.max(0, ms);
    this.dueMono = this.clock.mono() + delay;
    this.timer = this.timers.set(() => {
      this.timer = null;
      this.dueMono = null;
      void this.tick();
    }, delay);
  }

  /**
   * One poll. Any throw (store read, spawn, a signal handler) is logged by name only and the
   * next poll is still scheduled: `tick` runs from a timer, so nothing above would catch it.
   */
  private async tick(): Promise<void> {
    if (this.stopped || this.inFlight) return;
    let startedAt: Stamp | null = null;
    try {
      if (!this.options.hasProjects()) {
        this.schedule(this.options.noProjectRecheckMs ?? 1000);
        return;
      }
      startedAt = stampOf(this.clock);
      this.lastStartMono = startedAt.mono;
      const handle = this.options.run(this.options.timeoutMs ?? DEFAULT_POLL_TIMEOUT_MS);
      this.inFlight = handle;
      const result = await handle.result;
      if (this.stopped || this.inFlight !== handle) return;
      this.inFlight = null;
      this.deliver(result, startedAt, stampOf(this.clock));
    } catch (error) {
      this.inFlight = null;
      this.logFailure("agents_poll_tick_failed", error);
    }
    if (startedAt !== null) this.lastEndMono = this.clock.mono();
    this.scheduleNext(startedAt?.mono ?? null);
  }

  /**
   * Schedules the next poll `busyMs` or `idleMs` after `startedMono` (now when null), or
   * sooner when a `requestSoon` arrived during the poll.
   */
  private scheduleNext(startedMono: number | null): void {
    let interval = this.options.idleMs;
    try {
      if (this.options.anyBusy()) interval = this.options.busyMs;
    } catch (error) {
      this.logFailure("agents_poll_tick_failed", error);
    }
    let due = (startedMono ?? this.clock.mono()) + interval;
    if (this.soonAfterFlight) {
      this.soonAfterFlight = false;
      due = Math.min(due, this.soonDue());
    }
    this.schedule(due - this.clock.mono());
  }

  private logFailure(event: string, error: unknown): void {
    this.options.log.error(event, { name: error instanceof Error ? error.name : "unknown" });
  }

  /**
   * Turns a run result into its signal and hands it to `onSignal`; a throwing handler is logged
   * by name only. Returns the signal either way.
   */
  private deliver(
    result: RunResult,
    startedAt: Stamp,
    endedAt: Stamp,
  ): PollSignal | PollFailedSignal {
    const signal = this.signalOf(result, startedAt, endedAt);
    try {
      this.options.onSignal(signal);
    } catch (error) {
      this.logFailure("agents_poll_apply_failed", error);
    }
    return signal;
  }

  private signalOf(
    result: RunResult,
    startedAt: Stamp,
    endedAt: Stamp,
  ): PollSignal | PollFailedSignal {
    const { log } = this.options;
    if (!result.ok) {
      log.warn("agents_poll_failed", {
        reason: result.reason,
        ...(result.code === undefined ? {} : { code: result.code }),
      });
      return { kind: "pollFailed", startedAt, endedAt, reason: result.reason };
    }
    const parsed = parseAgentsJson(result.stdout);
    if (!parsed.ok) {
      log.warn("agents_poll_failed", { reason: parsed.reason });
      return { kind: "pollFailed", startedAt, endedAt, reason: parsed.reason };
    }
    if (parsed.droppedRows > 0) log.warn("agents_rows_invalid", { count: parsed.droppedRows });
    return { kind: "poll", rows: parsed.rows, startedAt, endedAt };
  }
}
