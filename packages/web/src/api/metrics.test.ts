import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchMetricsTrend, fetchWeeklyMetrics } from "./metrics.ts";

const WEEKLY = {
  week: "2026-W49",
  from: "2026-11-30T00:00:00.000Z",
  to: "2026-12-07T00:00:00.000Z",
  freshness: [
    {
      eventType: "session.updated",
      source: "poll",
      count: 10,
      p50Ms: 1000,
      p95Ms: 12000,
      maxMs: 12000,
      within2sPct: 80,
      within5sPct: 90,
    },
  ],
  waits: { count: 0, medianMs: null, p90Ms: null, censored: 0, byWaitingFor: [] },
  load: { hourly: [], summary: { cpuSelfPctMaxHour: 0, cpuTotalPctMaxHour: 0, rssMaxBytes: 0 } },
  reconciles: [],
  answers: { hub: 0, elsewhere: 0, hubSharePct: null, byKind: [] },
  watchdog: {
    episodes: 0,
    flags: 0,
    flagLatencyMedianMs: null,
    flagLatencyP90Ms: null,
    falseAlarms: 0,
    workingDays: 0,
    falseAlarmsPerWorkingDay: null,
    asks: { auto: 0, manual: 0 },
  },
  attention: {
    count: 0,
    medianMs: null,
    p90Ms: null,
    deskCount: 0,
    deskMedianMs: null,
    byKind: [],
    byResolution: { answered_in_hub: 0, answered_elsewhere: 0, gone: 0 },
  },
  byDeviceKind: {
    answers: { desk: 0, remote: 0, phone: 0 },
    waitMedianMs: { desk: null, away: null },
  },
};

function stubFetch(status: number, body: unknown) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify(body), { status });
    }),
  );
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe("weekly metrics API", () => {
  it("reads the current week, or the given one, and parses it with the contract", async () => {
    const calls = stubFetch(200, WEEKLY);
    expect(await fetchWeeklyMetrics("tok")).toEqual(WEEKLY);
    expect(calls[0]?.url).toBe("/api/v1/metrics/weekly");
    const headers = (calls[0]?.init.headers ?? {}) as Record<string, string>;
    expect(headers.authorization).toBe("Bearer tok");
    await fetchWeeklyMetrics("tok", "2026-W53");
    expect(calls[1]?.url).toBe("/api/v1/metrics/weekly?week=2026-W53");

    stubFetch(200, { ...WEEKLY, waits: { ...WEEKLY.waits, medianMs: "fast" } });
    await expect(fetchWeeklyMetrics("tok")).rejects.toThrow();
  });

  it("surfaces 400 bad_request as an ApiError code", async () => {
    stubFetch(400, { error: { code: "bad_request", message: "Invalid week" } });
    await expect(fetchWeeklyMetrics("tok", "abc")).rejects.toMatchObject({
      status: 400,
      code: "bad_request",
    });
  });
});

describe("metrics trend API", () => {
  it("reads the last N weeks and parses them with the contract", async () => {
    const weeks = [
      { week: "2026-W48", hubSharePct: null, attentionMedianMs: null, watchdogFlags: 0 },
      { week: "2026-W49", hubSharePct: 80, attentionMedianMs: 12000, watchdogFlags: 2 },
    ];
    const calls = stubFetch(200, weeks);
    expect(await fetchMetricsTrend("tok")).toEqual(weeks);
    expect(calls[0]?.url).toBe("/api/v1/metrics/trend?weeks=8");
    await fetchMetricsTrend("tok", 4);
    expect(calls[1]?.url).toBe("/api/v1/metrics/trend?weeks=4");
    stubFetch(200, [{ week: "2026-W49" }]);
    await expect(fetchMetricsTrend("tok")).rejects.toThrow();
  });
});
