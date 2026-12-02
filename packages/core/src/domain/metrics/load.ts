/**
 * The load sampler (R12, AD-33, OQ-E01-1): every 60 s one `load_samples` row with the core's
 * own CPU since the previous sample, the summed user+sys CPU of the minute's `claude agents
 * --json` children (as `/usr/bin/time -p` reported them), RSS, heap used, live sessions, and
 * the minute's poll, hook-event and client counts. Counters reset with each sample.
 */
import type { Db } from "../../store/db.ts";

export const SAMPLE_INTERVAL_MS = 60_000;

export interface CpuUsage {
  /** Microseconds, as `process.cpuUsage()` reports. */
  user: number;
  system: number;
}

export interface LoadSamplerOptions {
  db: Db;
  now?: () => number;
  cpuUsage?: () => CpuUsage;
  memoryUsage?: () => { rss: number; heapUsed: number };
  liveSessions: () => number;
  wsClients: () => number;
  intervalMs?: number;
  /** Called with a store error (the sampler goes on). */
  onError?: (error: unknown) => void;
}

/** One `load_samples` row. */
export interface LoadSampleRow {
  at: number;
  cpuSelfMs: number;
  cpuPollMs: number;
  rssBytes: number;
  heapUsedBytes: number;
  liveSessions: number;
  polls: number;
  hookEvents: number;
  wsClients: number;
}

export class LoadSampler {
  private readonly options: LoadSamplerOptions;
  private readonly now: () => number;
  private readonly cpuUsage: () => CpuUsage;
  private readonly memoryUsage: () => { rss: number; heapUsed: number };
  private timer: NodeJS.Timeout | null = null;
  private baseline: CpuUsage | null = null;
  private polls = 0;
  private cpuPollMs = 0;
  private hookEvents = 0;

  constructor(options: LoadSamplerOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.cpuUsage = options.cpuUsage ?? (() => process.cpuUsage());
    this.memoryUsage =
      options.memoryUsage ??
      (() => {
        const usage = process.memoryUsage();
        return { rss: usage.rss, heapUsed: usage.heapUsed };
      });
  }

  /** One finished poll child: counts it and adds its CPU (`null`: unknown, counts as 0). */
  pollRun(cpuMs: number | null): void {
    this.polls += 1;
    if (cpuMs !== null && Number.isFinite(cpuMs) && cpuMs > 0) this.cpuPollMs += cpuMs;
  }

  /** One admitted hook. */
  hookEvent(): void {
    this.hookEvents += 1;
  }

  /** Takes the CPU baseline, resets the counters and samples every interval (unref'd). */
  start(): void {
    if (this.timer) return;
    this.resetCounters();
    this.baseline = this.cpuUsage();
    this.timer = setInterval(() => {
      try {
        this.sample();
      } catch (error) {
        this.options.onError?.(error);
      }
    }, this.options.intervalMs ?? SAMPLE_INTERVAL_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /**
   * Writes one row (`INSERT OR REPLACE` on `at`) and resets the counters, also when the write
   * fails (that minute is lost; the error is thrown to the caller).
   */
  sample(): LoadSampleRow {
    const cpu = this.cpuUsage();
    const base = this.baseline ?? cpu;
    this.baseline = cpu;
    const memory = this.memoryUsage();
    const row: LoadSampleRow = {
      at: this.now(),
      cpuSelfMs: Math.max(0, Math.round((cpu.user - base.user + cpu.system - base.system) / 1000)),
      cpuPollMs: Math.round(this.cpuPollMs),
      rssBytes: Math.round(memory.rss),
      heapUsedBytes: Math.round(memory.heapUsed),
      liveSessions: this.options.liveSessions(),
      polls: this.polls,
      hookEvents: this.hookEvents,
      wsClients: this.options.wsClients(),
    };
    this.resetCounters();
    this.options.db
      .prepare(
        "INSERT OR REPLACE INTO load_samples (at, cpu_self_ms, cpu_poll_ms, rss_bytes, heap_used_bytes, live_sessions, polls, hook_events, ws_clients) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        row.at,
        row.cpuSelfMs,
        row.cpuPollMs,
        row.rssBytes,
        row.heapUsedBytes,
        row.liveSessions,
        row.polls,
        row.hookEvents,
        row.wsClients,
      );
    return row;
  }

  private resetCounters(): void {
    this.polls = 0;
    this.cpuPollMs = 0;
    this.hookEvents = 0;
  }
}
