/**
 * The weekly read (R10–R12, AD-33): every OKR number is computed here, from the store, for one
 * ISO week in UTC. Clients render the numbers as received (INV-1).
 *
 * - Freshness: per `(eventType, source)`, the week's hourly histograms summed; percentiles are
 *   the upper bound of the bucket holding the rank (`maxMs` for `b_over`).
 * - Waits: closed `session.wait` episodes started in the week; count, median and p90
 *   (nearest rank) over uncensored ones, `censored` counts the others, open ones are left out.
 * - Load: hourly CPU as % of one core (`Σ cpu ms / (samples · 60 s)`), RSS and live sessions.
 * - Reconciles: closed `core.reconcile` events started in the week.
 * - Answers (AD-46): `answer.*` rows started in the week, by kind and origin.
 * - Watchdog (E04 AD-68): silence episodes, flags and their latency, false alarms (distinct
 *   episodes whose latest mark is `marked`), working days (local days with a live session
 *   sample) and automatic and manual asks.
 */
import { toTime, type WeeklyMetrics } from "@agent-hub/contract";
import type { Db } from "../../store/db.ts";
import { readAnswers, TURN_EVENT } from "./answers.ts";
import { ASK_EVENT } from "./asks.ts";
import { dayIndexOf, weekDates } from "./days.ts";
import { FALSE_ALARM_EVENT } from "./false-alarms.ts";
import {
  BUCKET_COLUMNS,
  emptyHistogram,
  HOUR_MS,
  hourStartOf,
  percentileFromBuckets,
  withinPct,
} from "./freshness.ts";
import { SAMPLE_INTERVAL_MS } from "./load.ts";
import { SILENCE_EVENT } from "./silence.ts";
import { WAIT_EVENT } from "./waits.ts";

export const RECONCILE_EVENT = "core.reconcile";
const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;

export interface IsoWeek {
  /** `YYYY-Www`. */
  week: string;
  /** Monday 00:00 UTC (inclusive). */
  from: number;
  /** The next Monday 00:00 UTC (exclusive). */
  to: number;
}

/** Monday 00:00 UTC of ISO week 1 of `year` (the week holding 4 January). */
function week1Monday(year: number): number {
  const jan4 = Date.UTC(year, 0, 4);
  const dayIndex = (new Date(jan4).getUTCDay() + 6) % 7; // Monday = 0
  return jan4 - dayIndex * DAY_MS;
}

/** 52 or 53: the ISO week number of 28 December. */
export function weeksInIsoYear(year: number): number {
  return Math.floor((week1Monday(year + 1) - week1Monday(year)) / WEEK_MS);
}

function format(year: number, week: number): string {
  return `${String(year).padStart(4, "0")}-W${String(week).padStart(2, "0")}`;
}

/** `YYYY-Www` with week 1…52/53 of that ISO year, else null. */
export function parseIsoWeek(value: string): IsoWeek | null {
  const match = /^([0-9]{4})-W([0-9]{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const week = Number(match[2]);
  if (year < 1970 || week < 1 || week > weeksInIsoYear(year)) return null;
  const from = week1Monday(year) + (week - 1) * WEEK_MS;
  return { week: format(year, week), from, to: from + WEEK_MS };
}

/** The ISO week (UTC) holding `now`. */
export function currentIsoWeek(now: number): IsoWeek {
  const dayStart = Math.floor(now / DAY_MS) * DAY_MS;
  const dayIndex = (new Date(dayStart).getUTCDay() + 6) % 7;
  const monday = dayStart - dayIndex * DAY_MS;
  // The ISO year is the year of the week's Thursday.
  const year = new Date(monday + 3 * DAY_MS).getUTCFullYear();
  const week = Math.floor((monday - week1Monday(year)) / WEEK_MS) + 1;
  return { week: format(year, week), from: monday, to: monday + WEEK_MS };
}

/** Nearest rank: `sorted[ceil(p · n) − 1]`; null for no values. */
export function nearestRank(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[index] ?? null;
}

const round = (value: number, digits: number) => {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
};

type FreshnessSum = {
  event_type: string;
  source: string;
  count: number | null;
  max_ms: number | null;
} & Record<(typeof BUCKET_COLUMNS)[number], number | null>;

function readFreshness(db: Db, week: IsoWeek): WeeklyMetrics["freshness"] {
  const sums = BUCKET_COLUMNS.map((c) => `SUM(${c}) AS ${c}`).join(", ");
  const rows = db
    .prepare(
      `SELECT event_type, source, SUM(count) AS count, MAX(max_ms) AS max_ms, ${sums}
       FROM freshness_hourly WHERE hour_start >= ? AND hour_start < ?
       GROUP BY event_type, source ORDER BY event_type, source`,
    )
    .all(week.from, week.to) as FreshnessSum[];
  const out: WeeklyMetrics["freshness"] = [];
  for (const row of rows) {
    const histogram = emptyHistogram();
    histogram.count = row.count ?? 0;
    histogram.maxMs = row.max_ms ?? 0;
    histogram.buckets = BUCKET_COLUMNS.map((c) => row[c] ?? 0);
    if (histogram.count <= 0) continue;
    out.push({
      eventType: row.event_type,
      source: row.source,
      count: histogram.count,
      p50Ms: percentileFromBuckets(histogram, 0.5) ?? 0,
      p95Ms: percentileFromBuckets(histogram, 0.95) ?? 0,
      maxMs: histogram.maxMs,
      within2sPct: withinPct(histogram, 2000),
      within5sPct: withinPct(histogram, 5000),
    });
  }
  return out;
}

function readWaits(db: Db, week: IsoWeek): WeeklyMetrics["waits"] {
  const rows = db
    .prepare(
      `SELECT detail, started_at, ended_at, censored FROM metric_events
       WHERE name = ? AND started_at >= ? AND started_at < ? AND ended_at IS NOT NULL`,
    )
    .all(WAIT_EVENT, week.from, week.to) as Array<{
    detail: string | null;
    started_at: number;
    ended_at: number;
    censored: number;
  }>;
  const all: number[] = [];
  let censored = 0;
  const byDetail = new Map<string, number[]>();
  for (const row of rows) {
    const key = row.detail ?? "unknown";
    let list = byDetail.get(key);
    if (!list) {
      list = [];
      byDetail.set(key, list);
    }
    if (row.censored) {
      censored += 1;
      continue;
    }
    const duration = Math.max(0, row.ended_at - row.started_at);
    all.push(duration);
    list.push(duration);
  }
  const ascending = (a: number, b: number) => a - b;
  all.sort(ascending);
  return {
    count: all.length,
    medianMs: nearestRank(all, 0.5),
    p90Ms: nearestRank(all, 0.9),
    censored,
    byWaitingFor: [...byDetail.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([waitingFor, durations]) => {
        durations.sort(ascending);
        return {
          waitingFor,
          count: durations.length,
          medianMs: nearestRank(durations, 0.5),
          p90Ms: nearestRank(durations, 0.9),
        };
      }),
  };
}

function readLoad(db: Db, week: IsoWeek): WeeklyMetrics["load"] {
  const rows = db
    .prepare(
      `SELECT at, cpu_self_ms, cpu_poll_ms, rss_bytes, live_sessions FROM load_samples
       WHERE at >= ? AND at < ? ORDER BY at`,
    )
    .all(week.from, week.to) as Array<{
    at: number;
    cpu_self_ms: number | null;
    cpu_poll_ms: number | null;
    rss_bytes: number | null;
    live_sessions: number | null;
  }>;
  const hours = new Map<
    number,
    { n: number; self: number; poll: number; rssSum: number; rssMax: number; live: number }
  >();
  for (const row of rows) {
    const hourStart = hourStartOf(row.at);
    let hour = hours.get(hourStart);
    if (!hour) {
      hour = { n: 0, self: 0, poll: 0, rssSum: 0, rssMax: 0, live: 0 };
      hours.set(hourStart, hour);
    }
    hour.n += 1;
    hour.self += row.cpu_self_ms ?? 0;
    hour.poll += row.cpu_poll_ms ?? 0;
    hour.rssSum += row.rss_bytes ?? 0;
    hour.rssMax = Math.max(hour.rssMax, row.rss_bytes ?? 0);
    hour.live += row.live_sessions ?? 0;
  }
  const hourly: WeeklyMetrics["load"]["hourly"] = [];
  const summary = { cpuSelfPctMaxHour: 0, cpuTotalPctMaxHour: 0, rssMaxBytes: 0 };
  for (const [hourStart, hour] of [...hours.entries()].sort(([a], [b]) => a - b)) {
    const capacity = hour.n * SAMPLE_INTERVAL_MS;
    const cpuSelfPct = round((100 * hour.self) / capacity, 2);
    const cpuPollPct = round((100 * hour.poll) / capacity, 2);
    const cpuTotalPct = round((100 * (hour.self + hour.poll)) / capacity, 2);
    hourly.push({
      hourStart: toTime(hourStart),
      cpuSelfPct,
      cpuPollPct,
      rssAvgBytes: Math.round(hour.rssSum / hour.n),
      rssMaxBytes: hour.rssMax,
      liveSessionsAvg: round(hour.live / hour.n, 1),
    });
    summary.cpuSelfPctMaxHour = Math.max(summary.cpuSelfPctMaxHour, cpuSelfPct);
    summary.cpuTotalPctMaxHour = Math.max(summary.cpuTotalPctMaxHour, cpuTotalPct);
    summary.rssMaxBytes = Math.max(summary.rssMaxBytes, hour.rssMax);
  }
  return { hourly, summary };
}

function readReconciles(db: Db, week: IsoWeek): WeeklyMetrics["reconciles"] {
  const rows = db
    .prepare(
      `SELECT started_at, ended_at, detail FROM metric_events
       WHERE name = ? AND started_at >= ? AND started_at < ? AND ended_at IS NOT NULL
       ORDER BY started_at, id`,
    )
    .all(RECONCILE_EVENT, week.from, week.to) as Array<{
    started_at: number;
    ended_at: number;
    detail: string | null;
  }>;
  return rows.flatMap((row) =>
    row.detail === "start" || row.detail === "wake"
      ? [
          {
            at: toTime(row.started_at),
            trigger: row.detail,
            durationMs: Math.max(0, row.ended_at - row.started_at),
          },
        ]
      : [],
  );
}

function readWatchdog(db: Db, week: IsoWeek): WeeklyMetrics["watchdog"] {
  const silences = db
    .prepare(
      `SELECT started_at, ended_at, origin FROM metric_events
       WHERE name = ? AND started_at >= ? AND started_at < ?`,
    )
    .all(SILENCE_EVENT, week.from, week.to) as Array<{
    started_at: number;
    ended_at: number | null;
    origin: string | null;
  }>;
  const latencies: number[] = [];
  for (const row of silences) {
    if (row.origin === "flagged" && row.ended_at !== null) {
      latencies.push(Math.max(0, row.ended_at - row.started_at));
    }
  }
  latencies.sort((a, b) => a - b);
  // The latest mark of each episode decides (mark, undo, mark counts once).
  const marks = db
    .prepare(
      `SELECT started_at, origin, detail FROM metric_events
       WHERE name = ? AND started_at < ? ORDER BY started_at, id`,
    )
    .all(FALSE_ALARM_EVENT, week.to) as Array<{
    started_at: number;
    origin: string | null;
    detail: string | null;
  }>;
  const latest = new Map<string, { at: number; origin: string | null }>();
  for (const mark of marks) {
    if (mark.detail !== null) latest.set(mark.detail, { at: mark.started_at, origin: mark.origin });
  }
  let falseAlarms = 0;
  for (const mark of latest.values()) {
    if (mark.origin === "marked" && mark.at >= week.from) falseAlarms += 1;
  }
  const asks = db
    .prepare(
      `SELECT origin, count(*) AS n FROM metric_events
       WHERE name = ? AND started_at >= ? AND started_at < ? GROUP BY origin`,
    )
    .all(ASK_EVENT, week.from, week.to) as Array<{ origin: string | null; n: number }>;
  const askCount = (origin: string) => Number(asks.find((a) => a.origin === origin)?.n ?? 0);
  const samples = db
    .prepare(`SELECT at FROM load_samples WHERE at >= ? AND at < ? AND live_sessions > 0`)
    .all(week.from, week.to) as Array<{ at: number }>;
  const days = new Set<string>();
  for (const sample of samples) {
    const d = new Date(sample.at);
    days.add(`${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`);
  }
  const workingDays = days.size;
  return {
    episodes: silences.length,
    flags: silences.filter((row) => row.origin === "flagged").length,
    flagLatencyMedianMs: nearestRank(latencies, 0.5),
    flagLatencyP90Ms: nearestRank(latencies, 0.9),
    falseAlarms,
    workingDays,
    falseAlarmsPerWorkingDay: workingDays === 0 ? null : round(falseAlarms / workingDays, 2),
    asks: { auto: askCount("auto"), manual: askCount("manual") },
  };
}

/**
 * E03 (AD-59): `attention_requests` rows opened in the week. Waits (open to resolve) over the
 * answered ones (in the hub or elsewhere); `byResolution` counts every resolved row, `gone`
 * included; open rows are left out.
 */
function readAttention(db: Db, week: IsoWeek): WeeklyMetrics["attention"] {
  const rows = db
    .prepare(
      `SELECT kind, state, desk, opened_at, resolved_at FROM attention_requests
       WHERE opened_at >= ? AND opened_at < ? AND state != 'open' AND resolved_at IS NOT NULL`,
    )
    .all(week.from, week.to) as Array<{
    kind: string;
    state: string;
    desk: number;
    opened_at: number;
    resolved_at: number;
  }>;
  const byResolution = { answered_in_hub: 0, answered_elsewhere: 0, gone: 0 };
  const all: number[] = [];
  const desk: number[] = [];
  const byKind = new Map<string, number[]>([
    ["permission", []],
    ["question", []],
  ]);
  for (const row of rows) {
    if (row.state === "answered_in_hub" || row.state === "answered_elsewhere") {
      byResolution[row.state] += 1;
    } else if (row.state === "gone") {
      byResolution.gone += 1;
      continue;
    } else continue;
    const wait = Math.max(0, row.resolved_at - row.opened_at);
    all.push(wait);
    if (row.desk === 1) desk.push(wait);
    let list = byKind.get(row.kind);
    if (!list) {
      list = [];
      byKind.set(row.kind, list);
    }
    list.push(wait);
  }
  const ascending = (a: number, b: number) => a - b;
  all.sort(ascending);
  desk.sort(ascending);
  return {
    count: all.length,
    medianMs: nearestRank(all, 0.5),
    p90Ms: nearestRank(all, 0.9),
    deskCount: desk.length,
    deskMedianMs: nearestRank(desk, 0.5),
    byKind: [...byKind.entries()].map(([kind, waits]) => {
      waits.sort(ascending);
      return {
        kind: kind as "permission" | "question",
        count: waits.length,
        medianMs: nearestRank(waits, 0.5),
      };
    }),
    byResolution,
  };
}

/**
 * E06 (AD-79): hub `answer.*` rows per device kind and the `attention.wait` medians, bucketed by
 * `started_at`. `desk` waits include answers given at the Mac outside the hub (origin
 * `elsewhere`); `away` is `remote` plus `phone`.
 */
function readByDeviceKind(db: Db, week: IsoWeek): WeeklyMetrics["byDeviceKind"] {
  const answers = { desk: 0, remote: 0, phone: 0 };
  const counts = db
    .prepare(
      `SELECT device_kind AS kind, count(*) AS n FROM metric_events
       WHERE name LIKE 'answer.%' AND origin = 'hub' AND device_kind IN ('desk', 'remote', 'phone')
         AND started_at >= ? AND started_at < ? GROUP BY device_kind`,
    )
    .all(week.from, week.to) as Array<{ kind: keyof typeof answers; n: number }>;
  for (const row of counts) answers[row.kind] = Number(row.n);
  const waits = db
    .prepare(
      `SELECT origin, device_kind AS kind, started_at, ended_at FROM metric_events
       WHERE name = 'attention.wait' AND censored = 0 AND started_at >= ? AND started_at < ?`,
    )
    .all(week.from, week.to) as Array<{
    origin: string;
    kind: string | null;
    started_at: number;
    ended_at: number;
  }>;
  const desk: number[] = [];
  const away: number[] = [];
  for (const row of waits) {
    const wait = Math.max(0, row.ended_at - row.started_at);
    if (row.kind === "desk" || row.origin === "elsewhere") desk.push(wait);
    else if (row.kind === "remote" || row.kind === "phone") away.push(wait);
  }
  const ascending = (a: number, b: number) => a - b;
  desk.sort(ascending);
  away.sort(ascending);
  return {
    answers,
    waitMedianMs: { desk: nearestRank(desk, 0.5), away: nearestRank(away, 0.5) },
  };
}

/** FB-74: `turn.end` rows of the week by origin and local day. */
function readTurns(db: Db, week: IsoWeek): NonNullable<WeeklyMetrics["turns"]> {
  const rows = db
    .prepare(
      `SELECT started_at, origin FROM metric_events
       WHERE name = ? AND started_at >= ? AND started_at < ?`,
    )
    .all(TURN_EVENT, week.from, week.to) as Array<{ started_at: number; origin: string | null }>;
  const dates = weekDates(week.from);
  const byDay = dates.map((date) => ({ date, hub: 0, elsewhere: 0 }));
  const byOrigin = { hub: 0, elsewhere: 0 };
  for (const row of rows) {
    const origin = row.origin === "hub" ? "hub" : "elsewhere";
    byOrigin[origin] += 1;
    const day = byDay[dayIndexOf(dates, row.started_at)];
    if (day) day[origin] += 1;
  }
  return { total: byOrigin.hub + byOrigin.elsewhere, byOrigin, byDay };
}

/** The weekly read for `week` (already flushed histograms are all it sees). */
export function readWeekly(db: Db, week: IsoWeek): WeeklyMetrics {
  return {
    week: week.week,
    from: toTime(week.from),
    to: toTime(week.to),
    freshness: readFreshness(db, week),
    waits: readWaits(db, week),
    load: readLoad(db, week),
    reconciles: readReconciles(db, week),
    answers: readAnswers(db, week.from, week.to),
    watchdog: readWatchdog(db, week),
    attention: readAttention(db, week),
    byDeviceKind: readByDeviceKind(db, week),
    turns: readTurns(db, week),
  };
}
