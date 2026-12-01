/**
 * The `claude agents --json` poller (AD-4 amended, AD-25). One poll in flight at a time; the
 * next starts `pollBusyMs` after the last one started while any session is working or
 * waiting, else `pollIdleMs`. No poll runs while no project is registered. Raw stdout and
 * stderr are never logged: the output lists every session on the Mac.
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

export interface AgentsPollerOptions {
  run: () => RunHandle;
  /** False while no project is registered: nothing could be admitted, so no poll runs. */
  hasProjects: () => boolean;
  /** Any registered session working or waiting (read when scheduling the next poll). */
  anyBusy: () => boolean;
  busyMs: number;
  idleMs: number;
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
  private inFlight: RunHandle | null = null;
  private stopped = true;

  constructor(options: AgentsPollerOptions) {
    this.options = options;
    this.clock = options.clock ?? systemClock;
    this.timers = options.timers ?? systemTimers;
  }

  /** True while a poll child runs. */
  get polling(): boolean {
    return this.inFlight !== null;
  }

  /** Starts polling now (the first poll runs on the next timer turn). */
  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.schedule(0);
  }

  /** Stops scheduling and kills an in-flight child; its result is ignored. */
  stop(): void {
    this.stopped = true;
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
    this.inFlight?.kill();
    this.inFlight = null;
  }

  private schedule(ms: number): void {
    if (this.stopped) return;
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = this.timers.set(
      () => {
        this.timer = null;
        void this.tick();
      },
      Math.max(0, ms),
    );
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
      const handle = this.options.run();
      this.inFlight = handle;
      const result = await handle.result;
      if (this.stopped || this.inFlight !== handle) return;
      this.inFlight = null;
      const endedAt = stampOf(this.clock);
      try {
        this.deliver(result, startedAt, endedAt);
      } catch (error) {
        this.logFailure("agents_poll_apply_failed", error);
      }
    } catch (error) {
      this.inFlight = null;
      this.logFailure("agents_poll_tick_failed", error);
    }
    let interval = this.options.idleMs;
    try {
      if (this.options.anyBusy()) interval = this.options.busyMs;
    } catch (error) {
      this.logFailure("agents_poll_tick_failed", error);
    }
    this.schedule((startedAt?.mono ?? this.clock.mono()) + interval - this.clock.mono());
  }

  private logFailure(event: string, error: unknown): void {
    this.options.log.error(event, { name: error instanceof Error ? error.name : "unknown" });
  }

  private deliver(result: RunResult, startedAt: Stamp, endedAt: Stamp): void {
    const { log, onSignal } = this.options;
    if (!result.ok) {
      log.warn("agents_poll_failed", {
        reason: result.reason,
        ...(result.code === undefined ? {} : { code: result.code }),
      });
      onSignal({ kind: "pollFailed", startedAt, endedAt, reason: result.reason });
      return;
    }
    const parsed = parseAgentsJson(result.stdout);
    if (!parsed.ok) {
      log.warn("agents_poll_failed", { reason: parsed.reason });
      onSignal({ kind: "pollFailed", startedAt, endedAt, reason: parsed.reason });
      return;
    }
    if (parsed.droppedRows > 0) log.warn("agents_rows_invalid", { count: parsed.droppedRows });
    onSignal({ kind: "poll", rows: parsed.rows, startedAt, endedAt });
  }
}
