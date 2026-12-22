/**
 * `domain/metrics` (AD-22, AD-33): the only place OKR numbers come from. It owns freshness
 * histograms (fed by the event bus at the first socket write), wait episodes (fed by the roster
 * sink), the per-minute load sampler, `core.reconcile` records and the weekly read.
 *
 * Metric rows hold ids, event types, sources, `waitingFor`, triggers, times and counts only.
 * Store errors are logged by code and never thrown into the sink, the bus or the reconcile.
 */
import type { TrendMetrics, WeeklyMetrics } from "@agent-hub/contract";
import type { EventOrigin, FreshnessSampleListener } from "../../events/bus.ts";
import type { Logger } from "../../log.ts";
import type { Db } from "../../store/db.ts";
import type { Stamp } from "../clock.ts";
import type { Change } from "../roster.ts";
import { AnswerLedger } from "./answers.ts";
import { AskMetrics, type AskMetricsApi } from "./asks.ts";
import { FalseAlarmMetrics, type FalseAlarmMetricsApi } from "./false-alarms.ts";
import { FreshnessHistograms, type FreshnessSample } from "./freshness.ts";
import { type CpuUsage, LoadSampler } from "./load.ts";
import { SilenceEpisodes, type SilenceEpisodesApi, type SilenceOrigin } from "./silence.ts";
import { WaitTracker } from "./waits.ts";
import { currentIsoWeek, parseIsoWeek, RECONCILE_EVENT, readWeekly } from "./weekly.ts";

export type ReconcileTrigger = "start" | "wake";

/** Histograms are upserted this often (and at shutdown and before a weekly read). */
export const FLUSH_INTERVAL_MS = 5 * 60_000;

export interface MetricsOptions {
  db: Db;
  log: Logger;
  /** Sampler seams (tests). */
  cpuUsage?: () => CpuUsage;
  memoryUsage?: () => { rss: number; heapUsed: number };
  now?: () => number;
  sampleIntervalMs?: number;
  /** FB-83: whether this provider is a machine out of reach now. */
  away?: (provider: string) => boolean;
}

function codeOf(error: unknown): string {
  return String((error as { code?: unknown } | null)?.code ?? "unknown");
}

/**
 * What the metrics read of a signal: its kind and the stamps its origin and waits count from.
 * Claude's signals fit it; any provider's signal may (an unknown kind has no origin).
 */
export interface MeasuredSignal {
  kind: string;
  event?: string;
  at?: Stamp;
  startedAt?: Stamp;
  eventAt?: Stamp;
  previousStartedAt?: Stamp | null;
  /** `batch` (P4b-1): the plugin's origin source (`hook:Stop`, `poll`…) and whether it settles in a reconcile. */
  source?: string;
  settle?: boolean;
  /** `batch` (P4b-2b): false = not freshness-sampled (its waits still count from `source`). */
  sampled?: boolean;
}

function wallOf(stamp: Stamp | null | undefined): number {
  return stamp?.wall ?? 0;
}

export class Metrics {
  private readonly options: MetricsOptions;
  readonly freshness = new FreshnessHistograms();
  readonly waits: WaitTracker;
  /** OKR-1 answer origin (AD-46): the only writer of `hub_messages` and `answer.*`. */
  readonly answers: AnswerLedger;
  private readonly trendCache = new Map<string, TrendMetrics[number]>();
  /** Subagent silence episodes (E04 AD-68): the only writer of `subagent.silence`. */
  readonly silence: SilenceEpisodesApi;
  /** Status asks (E04 AD-68): the only writer of `subagent.ask`. */
  readonly asks: AskMetricsApi;
  /** False-alarm marks (E04 AD-68): the only writer of `subagent.false_alarm`. */
  readonly falseAlarms: FalseAlarmMetricsApi;
  private sampler: LoadSampler | null = null;
  /** Set between `beginReconcile` and `finishReconcile`. */
  private reconciling: { trigger: ReconcileTrigger; startedAt: Stamp } | null = null;
  /** Bound for `EventBus({onSample})`. */
  readonly onSample: FreshnessSampleListener = (sample) => this.sampleFreshness(sample);

  constructor(options: MetricsOptions) {
    this.options = options;
    this.waits = new WaitTracker(options.db);
    this.answers = new AnswerLedger({
      db: options.db,
      log: options.log,
      ...(options.now ? { now: options.now } : {}),
    });
    const episodes = new SilenceEpisodes(options.db);
    const log = options.log;
    // Store errors are logged by code and never thrown into the watchdog (as every metric).
    this.silence = {
      open: (sessionId, projectId, startedAt) => {
        try {
          return episodes.open(sessionId, projectId, startedAt);
        } catch (error) {
          log.error("metrics_silence_failed", { code: codeOf(error) });
          return null;
        }
      },
      close: (id, endedAt, origin: SilenceOrigin, detail) => {
        try {
          episodes.close(id, endedAt, origin, detail);
        } catch (error) {
          log.error("metrics_silence_failed", { code: codeOf(error) });
        }
      },
      closeOrphans: (keep, endedAt) => {
        try {
          episodes.closeOrphans(keep, endedAt);
        } catch (error) {
          log.error("metrics_silence_failed", { code: codeOf(error) });
        }
      },
      findOpen: (sessionId, startedAt, exclude) => {
        try {
          return episodes.findOpen(sessionId, startedAt, exclude);
        } catch (error) {
          log.error("metrics_silence_failed", { code: codeOf(error) });
          return null;
        }
      },
    };
    const asks = new AskMetrics(options.db);
    this.asks = {
      record: (ask) => {
        try {
          asks.record(ask);
        } catch (error) {
          log.error("metrics_ask_failed", { code: codeOf(error) });
        }
      },
      autoSince: (wall) => {
        try {
          return asks.autoSince(wall);
        } catch (error) {
          log.error("metrics_ask_failed", { code: codeOf(error) });
          // A store that cannot count must not allow unlimited asks.
          return Number.MAX_SAFE_INTEGER;
        }
      },
    };
    const falseAlarms = new FalseAlarmMetrics(options.db);
    this.falseAlarms = {
      record: (mark) => {
        try {
          falseAlarms.record(mark);
        } catch (error) {
          log.error("metrics_false_alarm_failed", { code: codeOf(error) });
        }
      },
    };
    this.guard("metrics_waits_load_failed", () => this.waits.load());
  }

  /**
   * The source and time a change of `signal` is measured from, or null for an unsampled one
   * (sweep, history health, a probe outside a reconcile). While a reconcile runs, its poll,
   * registry and probe signals count from the reconcile start.
   */
  originOf(signal: MeasuredSignal): EventOrigin | null {
    const reconcile = this.reconciling;
    switch (signal.kind) {
      case "hook":
        return { source: `hook:${signal.event}`, sourceAt: wallOf(signal.at) };
      case "poll":
      case "pollFailed":
        if (reconcile) return { source: "reconcile", sourceAt: reconcile.startedAt.wall };
        return {
          source: "poll",
          sourceAt: wallOf(signal.previousStartedAt ?? signal.startedAt),
        };
      case "registry":
        if (reconcile) return { source: "reconcile", sourceAt: reconcile.startedAt.wall };
        return { source: "registry", sourceAt: wallOf(signal.eventAt ?? signal.at) };
      case "batch":
        if (signal.settle && reconcile) {
          return { source: "reconcile", sourceAt: reconcile.startedAt.wall };
        }
        if (signal.sampled === false) return null;
        return signal.source ? { source: signal.source, sourceAt: wallOf(signal.at) } : null;
      case "probe":
        if (reconcile) return { source: "reconcile", sourceAt: reconcile.startedAt.wall };
        return null;
      default:
        return null;
    }
  }

  /** Waits use the event origin; a probe outside a reconcile (it only ever closes) its own. */
  private waitOriginOf(signal: MeasuredSignal): EventOrigin {
    const origin = this.originOf(signal);
    if (origin) return origin;
    return {
      source: signal.source ?? signal.kind,
      sourceAt: wallOf(signal.at ?? signal.startedAt),
    };
  }

  /** The roster sink, after its write-through: opens and closes wait episodes. */
  observe(signal: MeasuredSignal, changes: readonly Change[]): void {
    let origin: EventOrigin | null = null;
    for (const change of changes) {
      if (change.kind !== "session") continue;
      origin ??= this.waitOriginOf(signal);
      const { source, sourceAt } = origin;
      this.guard("metrics_wait_failed", () =>
        this.waits.observe(change.record, source, sourceAt, {
          deferClose: source === "reconcile",
          cutShort: this.options.away?.(change.record.provider) ?? false,
        }),
      );
    }
  }

  /** The bus's `onSample`: one event that left for a client. */
  sampleFreshness(sample: FreshnessSample): void {
    this.freshness.record(sample);
  }

  /** Upserts the histograms; on a store error memory is kept for the next flush. */
  flush(): void {
    this.guard("metrics_flush_failed", () => this.freshness.flush(this.options.db));
  }

  /** The reconcile started (after the bus hold): its signals count from `startedAt`. */
  beginReconcile(trigger: ReconcileTrigger, startedAt: Stamp): void {
    this.reconciling = { trigger, startedAt };
  }

  /**
   * The reconcile ended (before the bus release): records `core.reconcile` with `detail` the
   * trigger and a duration from the monotonic clock.
   */
  finishReconcile(trigger: ReconcileTrigger, startedAt: Stamp, endedAt: Stamp): void {
    this.reconciling = null;
    const durationMs = Math.max(0, Math.round(endedAt.mono - startedAt.mono));
    this.guard("metrics_reconcile_failed", () => {
      this.options.db
        .prepare(
          "INSERT INTO metric_events (name, session_id, project_id, started_at, ended_at, origin, detail, censored) VALUES (?, NULL, NULL, ?, ?, NULL, ?, 0)",
        )
        .run(RECONCILE_EVENT, startedAt.wall, startedAt.wall + durationMs, trigger);
    });
  }

  /** The reconcile's waits step (`isWaiting` reads the roster). */
  closeWaits(
    _trigger: ReconcileTrigger,
    at: number,
    isWaiting: (sessionId: string) => boolean,
  ): void {
    this.guard("metrics_wait_failed", () => this.waits.closeAtReconcile(isWaiting, at));
  }

  /** `projects.remove`: the project's open waits close censored. */
  censorProjectWaits(projectId: string, at: number): void {
    this.guard("metrics_wait_failed", () => this.waits.censorProject(projectId, at));
  }

  /** One finished `agents --json` child (`cpuMs` from `/usr/bin/time -p`, null if unknown). */
  pollRun(cpuMs: number | null): void {
    this.sampler?.pollRun(cpuMs);
  }

  /** One admitted hook. */
  hookEvent(): void {
    this.sampler?.hookEvent();
  }

  startSampler(sources: { liveSessions: () => number; wsClients: () => number }): void {
    if (this.sampler) return;
    const { cpuUsage, memoryUsage, now, sampleIntervalMs } = this.options;
    this.sampler = new LoadSampler({
      db: this.options.db,
      liveSessions: sources.liveSessions,
      wsClients: sources.wsClients,
      ...(cpuUsage ? { cpuUsage } : {}),
      ...(memoryUsage ? { memoryUsage } : {}),
      ...(now ? { now } : {}),
      ...(sampleIntervalMs === undefined ? {} : { intervalMs: sampleIntervalMs }),
      onError: (error) => this.options.log.error("metrics_sample_failed", { code: codeOf(error) }),
    });
    this.sampler.start();
  }

  stopSampler(): void {
    this.sampler?.stop();
  }

  /** The running sampler (tests take a sample at once). */
  get loadSampler(): LoadSampler | null {
    return this.sampler;
  }

  /**
   * The weekly read for `week` (`YYYY-Www`; the current UTC week when absent), after flushing
   * the histograms so the current hour is included. `"bad_week"` for a malformed week.
   */
  weekly(week: string | undefined, now: number): WeeklyMetrics | "bad_week" {
    const parsed = week === undefined ? currentIsoWeek(now) : parseIsoWeek(week);
    if (parsed === null) return "bad_week";
    this.flush();
    return readWeekly(this.options.db, parsed);
  }

  /**
   * FB-74: the last `weeks` ISO weeks (1…52, oldest first, the current one last), each from the
   * weekly read. A closed week is cached for the process lifetime; the current one is read anew.
   */
  trend(weeks: number, now: number): TrendMetrics {
    this.flush();
    const out: TrendMetrics = [];
    let week = currentIsoWeek(now);
    for (let i = 0; i < weeks; i += 1) {
      let entry = week.to <= now ? this.trendCache.get(week.week) : undefined;
      if (!entry) {
        const read = readWeekly(this.options.db, week);
        entry = {
          week: week.week,
          hubSharePct: read.answers.hubSharePct,
          attentionMedianMs: read.attention.medianMs,
          watchdogFlags: read.watchdog.flags,
        };
        if (week.to <= now) this.trendCache.set(week.week, entry);
      }
      out.unshift(entry);
      week = currentIsoWeek(week.from - 1);
    }
    return out;
  }

  private guard(event: string, fn: () => void): void {
    try {
      fn();
    } catch (error) {
      this.options.log.error(event, { code: codeOf(error) });
    }
  }
}
