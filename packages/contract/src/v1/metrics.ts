import { z } from "zod";
import { AttentionKind } from "./attention.ts";
import { Time } from "./common.ts";
import { WatchdogMetrics } from "./watchdog.ts";

/**
 * One freshness row of the weekly read (R10, AD-33): how long changes of one event type from
 * one source took from `sourceAt` to the first socket write. Every number is computed by the
 * core from its hourly histograms; clients show them as received (INV-1).
 */
export const FreshnessRow = z.object({
  eventType: z.string(),
  /** `hook:<Event>` | `poll` | `registry` | `command` | `reconcile`. */
  source: z.string(),
  count: z.number().int(),
  /** Upper bound of the histogram bucket holding the median (`maxMs` above 10 s). */
  p50Ms: z.number().int(),
  p95Ms: z.number().int(),
  maxMs: z.number().int(),
  within2sPct: z.number(),
  within5sPct: z.number(),
});
export type FreshnessRow = z.infer<typeof FreshnessRow>;

/** Waits for one `waitingFor` value: closed, uncensored episodes started in the week. */
export const WaitsByWaitingFor = z.object({
  waitingFor: z.string(),
  count: z.number().int(),
  medianMs: z.number().int().nullable(),
  /** FB-74: nearest-rank p90 of the same episodes (absent from an older core). */
  p90Ms: z.number().int().nullable().optional(),
});
export type WaitsByWaitingFor = z.infer<typeof WaitsByWaitingFor>;

/** One hour of load samples (R12): CPU as % of one core, the core's own and its poll children's. */
export const LoadHour = z.object({
  hourStart: Time,
  /** Core process CPU, % of one core. */
  cpuSelfPct: z.number(),
  /** CPU of `claude agents --json` children, % of one core. */
  cpuPollPct: z.number(),
  rssAvgBytes: z.number().int(),
  rssMaxBytes: z.number().int(),
  liveSessionsAvg: z.number(),
});
export type LoadHour = z.infer<typeof LoadHour>;

/** One reconcile of the week (R4 evidence): its start, trigger and duration. */
export const ReconcileTiming = z.object({
  at: Time,
  trigger: z.enum(["start", "wake"]),
  durationMs: z.number().int(),
});
export type ReconcileTiming = z.infer<typeof ReconcileTiming>;

/** One answer kind of the week (AD-46, AD-59): `message | interrupt | launch | continue | approval | question` (open enum). */
export const AnswersByKind = z.object({
  kind: z.string(),
  hub: z.number().int(),
  elsewhere: z.number().int(),
});
export type AnswersByKind = z.infer<typeof AnswersByKind>;

/** Hub answers of one day split by the answering device's kind (rows without a device are not counted). */
export const AnswersByDeviceKind = z.object({
  desk: z.number().int(),
  remote: z.number().int(),
  phone: z.number().int(),
});
export type AnswersByDeviceKind = z.infer<typeof AnswersByDeviceKind>;

/** One day of the week's answers (FB-74): `date` is the calendar day `YYYY-MM-DD`, bucketed by the Mac's local time. */
export const AnswersByDay = z.object({
  date: z.string(),
  hub: z.number().int(),
  elsewhere: z.number().int(),
  byDevice: AnswersByDeviceKind,
});
export type AnswersByDay = z.infer<typeof AnswersByDay>;

/**
 * OKR-1 (AD-46): answers given in the hub against answers given elsewhere. `hubSharePct` is
 * `round1(100 * hub / (hub + elsewhere))`, null when both are 0.
 */
export const AnswersMetrics = z.object({
  hub: z.number().int(),
  elsewhere: z.number().int(),
  hubSharePct: z.number().nullable(),
  byKind: z.array(AnswersByKind),
  /** FB-74: seven local days of the ISO week, Monday first (absent from an older core). */
  byDay: z.array(AnswersByDay).optional(),
});
export type AnswersMetrics = z.infer<typeof AnswersMetrics>;

/** One attention kind of the week: answered requests of that kind (E03, AD-59). */
export const AttentionByKind = z.object({
  kind: AttentionKind,
  count: z.number().int(),
  medianMs: z.number().int().nullable(),
});
export type AttentionByKind = z.infer<typeof AttentionByKind>;

/**
 * OKR-2 for approvals and questions (E03, AD-59): the wait from open to resolve over requests
 * answered in the hub or elsewhere and opened in the week; gone requests only count in
 * `byResolution`. `deskMedianMs` covers requests opened while a paired interface was connected.
 */
export const AttentionMetrics = z.object({
  count: z.number().int(),
  medianMs: z.number().int().nullable(),
  p90Ms: z.number().int().nullable(),
  deskCount: z.number().int(),
  deskMedianMs: z.number().int().nullable(),
  byKind: z.array(AttentionByKind),
  byResolution: z.object({
    answered_in_hub: z.number().int(),
    answered_elsewhere: z.number().int(),
    gone: z.number().int(),
  }),
});
export type AttentionMetrics = z.infer<typeof AttentionMetrics>;

/** OKR-1/OKR-2 split by the answering device's kind (E06, AD-79). */
export const ByDeviceKindMetrics = z.object({
  /** Hub `answer.*` rows per device kind (rows without a device are not counted). */
  answers: z.object({
    desk: z.number().int(),
    remote: z.number().int(),
    phone: z.number().int(),
  }),
  /** Median wait to answer: `desk` includes answers given at the Mac outside the hub; `away` is remote plus phone. */
  waitMedianMs: z.object({
    desk: z.number().int().nullable(),
    away: z.number().int().nullable(),
  }),
});
export type ByDeviceKindMetrics = z.infer<typeof ByDeviceKindMetrics>;

/** One day of finished turns (FB-74): `Stop`-closed assistant turns by who started them. */
export const TurnsByDay = z.object({
  date: z.string(),
  hub: z.number().int(),
  elsewhere: z.number().int(),
});
export type TurnsByDay = z.infer<typeof TurnsByDay>;

/**
 * Turns of the week (FB-74): a turn is closed by a `Stop` hook; its origin is `hub` when the
 * session's latest prompt was sent by the hub, else `elsewhere`. Counted from the day this
 * counter shipped, so earlier weeks read 0.
 */
export const TurnsMetrics = z.object({
  total: z.number().int(),
  byOrigin: z.object({ hub: z.number().int(), elsewhere: z.number().int() }),
  byDay: z.array(TurnsByDay),
});
export type TurnsMetrics = z.infer<typeof TurnsMetrics>;

/**
 * `GET /api/v1/metrics/weekly?week=YYYY-Www`: OKR-4 freshness, OKR-2 waits, hub load and
 * reconcile timings for one ISO week in UTC (`from` inclusive, `to` exclusive).
 */
export const WeeklyMetrics = z.object({
  week: z.string(),
  from: Time,
  to: Time,
  freshness: z.array(FreshnessRow),
  waits: z.object({
    count: z.number().int(),
    medianMs: z.number().int().nullable(),
    p90Ms: z.number().int().nullable(),
    /** Episodes cut by core downtime; excluded from the median. */
    censored: z.number().int(),
    byWaitingFor: z.array(WaitsByWaitingFor),
  }),
  load: z.object({
    hourly: z.array(LoadHour),
    summary: z.object({
      cpuSelfPctMaxHour: z.number(),
      cpuTotalPctMaxHour: z.number(),
      rssMaxBytes: z.number().int(),
    }),
  }),
  reconciles: z.array(ReconcileTiming),
  /** OKR-1 answers by origin (E02, AD-46). */
  answers: AnswersMetrics,
  /** OKR-3 subagent watchdog (E04, AD-68). */
  watchdog: WatchdogMetrics,
  /** OKR-2 approvals and questions (E03, AD-59). */
  attention: AttentionMetrics,
  /** OKR-1/OKR-2 away from the desk (E06, AD-79). */
  byDeviceKind: ByDeviceKindMetrics,
  /** Finished turns (FB-74; absent from an older core). */
  turns: TurnsMetrics.optional(),
});
export type WeeklyMetrics = z.infer<typeof WeeklyMetrics>;

/** The `week` query value: an ISO week, e.g. `2026-W49` (the core also checks the range). */
export const ISO_WEEK_PATTERN = /^[0-9]{4}-W[0-9]{2}$/;

/** One ISO week of the trend (FB-74); the figures are null when the week has no data. */
export const TrendWeek = z.object({
  week: z.string(),
  hubSharePct: z.number().nullable(),
  attentionMedianMs: z.number().int().nullable(),
  watchdogFlags: z.number().int(),
});
export type TrendWeek = z.infer<typeof TrendWeek>;

/** `GET /api/v1/metrics/trend?weeks=8` (FB-74): the last `weeks` ISO weeks, oldest first, the current one last. */
export const TrendMetrics = z.array(TrendWeek);
export type TrendMetrics = z.infer<typeof TrendMetrics>;
