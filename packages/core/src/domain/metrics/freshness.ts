/**
 * Freshness histograms (R10, AD-33): for each change that reaches a client, the delay from
 * its `sourceAt` to its first socket write goes into an hourly histogram per
 * `(eventType, source)`. Held in memory and upserted additively into `freshness_hourly`
 * every 5 minutes, at shutdown and before a weekly read.
 */
import { inTransaction } from "../../store/commands.ts";
import type { Db } from "../../store/db.ts";

export const HOUR_MS = 3_600_000;

/** Bucket upper bounds (ms): `b100` holds ≤100 ms, …, `b10000` ≤10 s; `b_over` the rest. */
export const BUCKETS_MS = [100, 250, 500, 1000, 2000, 3000, 5000, 10000] as const;

/** The `freshness_hourly` bucket columns, in `BUCKETS_MS` order, then `b_over`. */
export const BUCKET_COLUMNS = [
  "b100",
  "b250",
  "b500",
  "b1000",
  "b2000",
  "b3000",
  "b5000",
  "b10000",
  "b_over",
] as const;

/** Index into `BUCKET_COLUMNS` for a delay; `BUCKETS_MS.length` is `b_over`. */
export function bucketOf(ms: number): number {
  for (let i = 0; i < BUCKETS_MS.length; i += 1) {
    if (ms <= (BUCKETS_MS[i] as number)) return i;
  }
  return BUCKETS_MS.length;
}

/** Start of the UTC hour holding `ms`. */
export function hourStartOf(ms: number): number {
  return Math.floor(ms / HOUR_MS) * HOUR_MS;
}

/** One sample: an event that left for a client at `leftAt`, caused at `sourceAt` (wall ms). */
export interface FreshnessSample {
  eventType: string;
  source: string;
  leftAt: number;
  sourceAt: number;
}

export interface Histogram {
  count: number;
  sumMs: number;
  maxMs: number;
  /** Counts per `BUCKET_COLUMNS` entry. */
  buckets: number[];
}

interface Cell {
  hourStart: number;
  eventType: string;
  source: string;
  histogram: Histogram;
}

export function emptyHistogram(): Histogram {
  return { count: 0, sumMs: 0, maxMs: 0, buckets: BUCKET_COLUMNS.map(() => 0) };
}

/**
 * The upper bound of the bucket holding rank `ceil(p · count)`; `maxMs` when that is the
 * `b_over` bucket. Null for an empty histogram.
 */
export function percentileFromBuckets(histogram: Histogram, p: number): number | null {
  if (histogram.count <= 0) return null;
  const rank = Math.max(1, Math.ceil(p * histogram.count));
  let seen = 0;
  for (let i = 0; i < BUCKETS_MS.length; i += 1) {
    seen += histogram.buckets[i] ?? 0;
    if (seen >= rank) return BUCKETS_MS[i] as number;
  }
  return histogram.maxMs;
}

/** `100 · (samples ≤ limitMs) / count`, rounded to 0.1; `limitMs` must be a bucket bound. */
export function withinPct(histogram: Histogram, limitMs: number): number {
  if (histogram.count <= 0) return 0;
  let within = 0;
  for (let i = 0; i < BUCKETS_MS.length; i += 1) {
    if ((BUCKETS_MS[i] as number) > limitMs) break;
    within += histogram.buckets[i] ?? 0;
  }
  return Math.round((1000 * within) / histogram.count) / 10;
}

const UPSERT_SQL = `INSERT INTO freshness_hourly (hour_start, event_type, source, count, sum_ms, max_ms, ${BUCKET_COLUMNS.join(", ")})
VALUES (?, ?, ?, ?, ?, ?, ${BUCKET_COLUMNS.map(() => "?").join(", ")})
ON CONFLICT (hour_start, event_type, source) DO UPDATE SET
  count = coalesce(count, 0) + excluded.count,
  sum_ms = coalesce(sum_ms, 0) + excluded.sum_ms,
  max_ms = max(coalesce(max_ms, 0), excluded.max_ms),
  ${BUCKET_COLUMNS.map((c) => `${c} = coalesce(${c}, 0) + excluded.${c}`).join(",\n  ")}`;

/** In-memory hourly histograms since the last flush. */
export class FreshnessHistograms {
  private cells = new Map<string, Cell>();

  /** Adds one sample to the hour of `leftAt`; a negative delay counts as 0. */
  record(sample: FreshnessSample): void {
    const ms = Math.max(0, Math.round(sample.leftAt - sample.sourceAt));
    const hourStart = hourStartOf(sample.leftAt);
    const key = `${hourStart}\u0000${sample.eventType}\u0000${sample.source}`;
    let cell = this.cells.get(key);
    if (!cell) {
      cell = {
        hourStart,
        eventType: sample.eventType,
        source: sample.source,
        histogram: emptyHistogram(),
      };
      this.cells.set(key, cell);
    }
    const h = cell.histogram;
    h.count += 1;
    h.sumMs += ms;
    h.maxMs = Math.max(h.maxMs, ms);
    const index = bucketOf(ms);
    h.buckets[index] = (h.buckets[index] ?? 0) + 1;
  }

  /** Cells not yet flushed. */
  get pending(): number {
    return this.cells.size;
  }

  /**
   * Upserts every cell additively in one transaction, then forgets them. On a store error
   * nothing is written (rolled back), memory is kept for the next flush, and it throws.
   */
  flush(db: Db): void {
    if (this.cells.size === 0) return;
    const cells = [...this.cells.values()];
    inTransaction(db, () => {
      const statement = db.prepare(UPSERT_SQL);
      for (const cell of cells) {
        const h = cell.histogram;
        statement.run(
          cell.hourStart,
          cell.eventType,
          cell.source,
          h.count,
          h.sumMs,
          h.maxMs,
          ...h.buckets,
        );
      }
    });
    this.cells = new Map();
  }
}
