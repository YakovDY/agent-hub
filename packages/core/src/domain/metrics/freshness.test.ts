import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Db, openStore } from "../../store/db.ts";
import {
  BUCKET_COLUMNS,
  bucketOf,
  emptyHistogram,
  FreshnessHistograms,
  HOUR_MS,
  percentileFromBuckets,
  withinPct,
} from "./freshness.ts";

const T0 = Date.parse("2026-12-01T10:00:00.000Z");

describe("freshness buckets", () => {
  it("puts each delay in the bucket of its upper bound", () => {
    const column = (ms: number) => BUCKET_COLUMNS[bucketOf(ms)];
    expect(column(0)).toBe("b100");
    expect(column(100)).toBe("b100");
    expect(column(101)).toBe("b250");
    expect(column(250)).toBe("b250");
    expect(column(2000)).toBe("b2000");
    expect(column(2001)).toBe("b3000");
    expect(column(10_000)).toBe("b10000");
    expect(column(10_001)).toBe("b_over");
  });

  it("percentiles are the upper bound of the bucket holding the rank, maxMs above 10 s", () => {
    const h = emptyHistogram();
    // 10 samples: 6 in b100, 3 in b2000, 1 over 10 s (max 42 s).
    h.count = 10;
    h.maxMs = 42_000;
    h.buckets[0] = 6;
    h.buckets[4] = 3;
    h.buckets[8] = 1;
    expect(percentileFromBuckets(h, 0.5)).toBe(100);
    expect(percentileFromBuckets(h, 0.6)).toBe(100);
    expect(percentileFromBuckets(h, 0.7)).toBe(2000);
    expect(percentileFromBuckets(h, 0.95)).toBe(42_000);
    expect(withinPct(h, 2000)).toBe(90);
    expect(withinPct(h, 5000)).toBe(90);
    expect(percentileFromBuckets(emptyHistogram(), 0.5)).toBeNull();
    expect(withinPct(emptyHistogram(), 2000)).toBe(0);
  });

  it("rounds the within-percentages to 0.1", () => {
    const h = emptyHistogram();
    h.count = 3;
    h.buckets[0] = 2;
    h.buckets[6] = 1;
    expect(withinPct(h, 2000)).toBe(66.7);
    expect(withinPct(h, 5000)).toBe(100);
  });
});

describe("FreshnessHistograms", () => {
  let dir: string;
  let db: Db;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "ah-fresh-"));
    db = await openStore({ path: join(dir, "hub.db"), backupDir: dir });
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const rows = () =>
    db
      .prepare("SELECT * FROM freshness_hourly ORDER BY hour_start, event_type, source")
      .all() as Array<Record<string, number | string>>;

  it("records by the hour of leftAt and (eventType, source); a negative delay counts as 0", () => {
    const h = new FreshnessHistograms();
    h.record({ eventType: "session.updated", source: "poll", leftAt: T0 + 50, sourceAt: T0 });
    h.record({ eventType: "session.updated", source: "poll", leftAt: T0 + 3000, sourceAt: T0 });
    h.record({ eventType: "session.updated", source: "hook:Stop", leftAt: T0, sourceAt: T0 + 5 });
    h.record({
      eventType: "session.updated",
      source: "poll",
      leftAt: T0 + HOUR_MS,
      sourceAt: T0 + HOUR_MS - 20_000,
    });
    h.flush(db);
    expect(rows()).toEqual([
      expect.objectContaining({
        hour_start: T0,
        source: "hook:Stop",
        count: 1,
        sum_ms: 0,
        max_ms: 0,
        b100: 1,
      }),
      expect.objectContaining({
        hour_start: T0,
        source: "poll",
        count: 2,
        sum_ms: 3050,
        max_ms: 3000,
        b100: 1,
        b3000: 1,
        b_over: 0,
      }),
      expect.objectContaining({
        hour_start: T0 + HOUR_MS,
        source: "poll",
        count: 1,
        max_ms: 20_000,
        b_over: 1,
      }),
    ]);
    expect(h.pending).toBe(0);
  });

  it("upserts additively: counts, sums and buckets add, max_ms keeps the larger", () => {
    const h = new FreshnessHistograms();
    h.record({ eventType: "e", source: "poll", leftAt: T0 + 900, sourceAt: T0 });
    h.flush(db);
    h.record({ eventType: "e", source: "poll", leftAt: T0 + 400, sourceAt: T0 });
    h.record({ eventType: "e", source: "poll", leftAt: T0 + 200, sourceAt: T0 });
    h.flush(db);
    expect(rows()).toEqual([
      expect.objectContaining({
        count: 3,
        sum_ms: 1500,
        max_ms: 900,
        b250: 1,
        b500: 1,
        b1000: 1,
      }),
    ]);
  });

  it("keeps memory for a retry when the store write fails", () => {
    const h = new FreshnessHistograms();
    h.record({ eventType: "e", source: "poll", leftAt: T0 + 10, sourceAt: T0 });
    db.exec("ALTER TABLE freshness_hourly RENAME TO freshness_gone");
    expect(() => h.flush(db)).toThrow();
    expect(h.pending).toBe(1);
    db.exec("ALTER TABLE freshness_gone RENAME TO freshness_hourly");
    h.flush(db);
    expect(rows()).toEqual([expect.objectContaining({ count: 1 })]);
  });
});
