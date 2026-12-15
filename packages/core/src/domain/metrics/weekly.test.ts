/** The weekly read (criterion 5) on a seeded store, and the ISO week edges. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WeeklyMetrics } from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Db, openStore } from "../../store/db.ts";
import { weekDates } from "./days.ts";
import { HOUR_MS } from "./freshness.ts";
import { currentIsoWeek, nearestRank, parseIsoWeek, readWeekly } from "./weekly.ts";

const at = (iso: string) => Date.parse(iso);
const iso = (ms: number) => new Date(ms).toISOString();

describe("ISO weeks (UTC)", () => {
  it("parses YYYY-Www within the ISO year's 52 or 53 weeks", () => {
    expect(parseIsoWeek("2026-W01")).toEqual({
      week: "2026-W01",
      from: at("2025-12-29T00:00:00.000Z"),
      to: at("2026-01-05T00:00:00.000Z"),
    });
    expect(parseIsoWeek("2026-W53")?.from).toBe(at("2026-12-28T00:00:00.000Z"));
    expect(parseIsoWeek("2020-W53")?.from).toBe(at("2020-12-28T00:00:00.000Z"));
    for (const bad of ["2025-W53", "2026-W54", "2026-W00", "2026-W1", "abc", "", "2026W49"]) {
      expect(parseIsoWeek(bad), bad).toBeNull();
    }
  });

  it("finds the current week, with the ISO year of its Thursday", () => {
    expect(currentIsoWeek(at("2026-12-01T10:00:00.000Z")).week).toBe("2026-W49");
    expect(currentIsoWeek(at("2027-01-03T23:59:59.999Z")).week).toBe("2026-W53");
    expect(currentIsoWeek(at("2027-01-04T00:00:00.000Z")).week).toBe("2027-W01");
    expect(currentIsoWeek(at("2025-12-29T00:00:00.000Z")).week).toBe("2026-W01");
    expect(currentIsoWeek(at("2025-12-28T23:59:59.999Z")).week).toBe("2025-W52");
  });

  it("takes the nearest rank", () => {
    expect(nearestRank([], 0.5)).toBeNull();
    expect(nearestRank([7], 0.9)).toBe(7);
    expect(nearestRank([1, 2, 3, 4], 0.5)).toBe(2);
    expect(nearestRank([1, 2, 3, 4, 5], 0.5)).toBe(3);
    expect(nearestRank([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9)).toBe(9);
  });
});

describe("readWeekly", () => {
  let dir: string;
  let db: Db;
  const week = parseIsoWeek("2026-W49");
  if (!week) throw new Error("bad test week");
  const MON = week.from;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "ah-weekly-"));
    db = await openStore({ path: join(dir, "hub.db"), backupDir: dir });
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function freshness(
    hourStart: number,
    source: string,
    values: { count: number; max: number; b: Partial<Record<string, number>> },
  ) {
    const cols = ["b100", "b250", "b500", "b1000", "b2000", "b3000", "b5000", "b10000", "b_over"];
    db.prepare(
      `INSERT INTO freshness_hourly (hour_start, event_type, source, count, sum_ms, max_ms, ${cols.join(", ")}) VALUES (?, ?, ?, ?, ?, ?, ${cols.map(() => "?").join(", ")})`,
    ).run(
      hourStart,
      "session.updated",
      source,
      values.count,
      0,
      values.max,
      ...cols.map((c) => values.b[c] ?? 0),
    );
  }

  function wait(start: number, durationMs: number | null, detail: string | null, censored = 0) {
    db.prepare(
      "INSERT INTO metric_events (name, session_id, started_at, ended_at, origin, detail, censored) VALUES ('session.wait', 's', ?, ?, 'poll', ?, ?)",
    ).run(start, durationMs === null ? null : start + durationMs, detail, censored);
  }

  function load(atMs: number, selfMs: number, pollMs: number, rss: number, live: number) {
    db.prepare(
      "INSERT INTO load_samples (at, cpu_self_ms, cpu_poll_ms, rss_bytes, heap_used_bytes, live_sessions, polls, hook_events, ws_clients) VALUES (?, ?, ?, ?, 1, ?, 0, 0, 0)",
    ).run(atMs, selfMs, pollMs, rss, live);
  }

  it("is empty but valid for a week without data", () => {
    const read = readWeekly(db, week);
    expect(WeeklyMetrics.parse(read)).toEqual(read);
    expect(read).toMatchObject({
      week: "2026-W49",
      from: "2026-11-30T00:00:00.000Z",
      to: "2026-12-07T00:00:00.000Z",
      freshness: [],
      waits: { count: 0, medianMs: null, p90Ms: null, censored: 0, byWaitingFor: [] },
      load: {
        hourly: [],
        summary: { cpuSelfPctMaxHour: 0, cpuTotalPctMaxHour: 0, rssMaxBytes: 0 },
      },
      reconciles: [],
      answers: {
        hub: 0,
        elsewhere: 0,
        hubSharePct: null,
        byKind: [
          { kind: "message", hub: 0, elsewhere: 0 },
          { kind: "interrupt", hub: 0, elsewhere: 0 },
          { kind: "launch", hub: 0, elsewhere: 0 },
          { kind: "continue", hub: 0, elsewhere: 0 },
          { kind: "approval", hub: 0, elsewhere: 0 },
          { kind: "question", hub: 0, elsewhere: 0 },
        ],
      },
      attention: {
        count: 0,
        medianMs: null,
        p90Ms: null,
        deskCount: 0,
        deskMedianMs: null,
        byKind: [
          { kind: "permission", count: 0, medianMs: null },
          { kind: "question", count: 0, medianMs: null },
        ],
        byResolution: { answered_in_hub: 0, answered_elsewhere: 0, gone: 0 },
      },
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
      byDeviceKind: {
        answers: { desk: 0, remote: 0, phone: 0 },
        waitMedianMs: { desk: null, away: null },
      },
    });
  });

  it("AD-79: splits hub answers and waits by device kind, leaving old and device-less rows out", () => {
    const insert = db.prepare(
      "INSERT INTO metric_events (name, session_id, started_at, ended_at, origin, detail, censored, device_kind) VALUES (?, 's', ?, ?, ?, NULL, 0, ?)",
    );
    for (const [name, startedAt, endedAt, origin, kind] of [
      ["answer.approval", MON + 1, MON + 1, "hub", "phone"],
      ["answer.approval", MON + 2, MON + 2, "hub", "phone"],
      ["answer.message", MON + 3, MON + 3, "hub", "desk"],
      ["answer.interrupt", MON + 4, MON + 4, "hub", "remote"],
      ["answer.message", MON + 5, MON + 5, "hub", null],
      ["answer.message", MON + 6, MON + 6, "elsewhere", null],
      ["answer.message", MON - 1, MON - 1, "hub", "desk"],
      ["attention.wait", MON + 10, MON + 1010, "hub", "phone"],
      ["attention.wait", MON + 10, MON + 3010, "hub", "phone"],
      ["attention.wait", MON + 10, MON + 510, "hub", "desk"],
      ["attention.wait", MON + 10, MON + 110, "elsewhere", null],
      ["attention.wait", MON + 10, MON + 7010, "hub", null],
    ] as const) {
      insert.run(name, startedAt, endedAt, origin, kind);
    }
    const read = readWeekly(db, week);
    expect(WeeklyMetrics.parse(read)).toEqual(read);
    expect(read.byDeviceKind).toEqual({
      answers: { desk: 1, remote: 1, phone: 2 },
      waitMedianMs: { desk: 100, away: 1000 },
    });
  });

  it("req 3: the watchdog block counts episodes, flags, latency, false alarms, working days and asks", () => {
    const silence = (start: number, end: number | null, origin: string | null) =>
      db
        .prepare(
          "INSERT INTO metric_events (name, session_id, started_at, ended_at, origin, detail, censored) VALUES ('subagent.silence', 's', ?, ?, ?, 'not_asked', 0)",
        )
        .run(start, end, origin);
    const mark = (atMs: number, origin: string, episode: string) =>
      db
        .prepare(
          "INSERT INTO metric_events (name, session_id, started_at, ended_at, origin, detail, censored) VALUES ('subagent.false_alarm', 's', ?, ?, ?, ?, 0)",
        )
        .run(atMs, atMs, origin, episode);
    const ask = (atMs: number, origin: string) =>
      db
        .prepare(
          "INSERT INTO metric_events (name, session_id, started_at, ended_at, origin, detail, censored) VALUES ('subagent.ask', 's', ?, ?, ?, 'host', 0)",
        )
        .run(atMs, atMs, origin);
    silence(MON + 1000, MON + 541_000, "flagged"); // flagged after 9 min
    silence(MON + 2000_000, MON + 2060_000, "recovered");
    silence(MON - 5000, MON - 1000, "flagged"); // last week: not counted
    // mark, undo, mark counts once; an episode whose last row is `undone` counts not at all.
    mark(MON + 600_000, "marked", "epi_1");
    mark(MON + 610_000, "undone", "epi_1");
    mark(MON + 620_000, "marked", "epi_1");
    mark(MON + 630_000, "marked", "epi_2");
    mark(MON + 640_000, "undone", "epi_2");
    ask(MON + 3000_000, "auto");
    ask(MON + 3001_000, "manual");
    ask(MON + 3002_000, "manual");
    ask(MON - 1000, "auto");
    // Working days: local days with a live session sample; a sample with 0 live does not count.
    load(MON + 60_000, 0, 0, 1, 1);
    load(MON + 120_000, 0, 0, 1, 2);
    load(MON + 3 * 24 * HOUR_MS, 0, 0, 1, 0);

    const read = readWeekly(db, week);
    expect(WeeklyMetrics.parse(read)).toEqual(read);
    expect(read.watchdog).toEqual({
      episodes: 2,
      flags: 1,
      flagLatencyMedianMs: 540_000,
      flagLatencyP90Ms: 540_000,
      falseAlarms: 1,
      workingDays: 1,
      falseAlarmsPerWorkingDay: 1,
      asks: { auto: 1, manual: 2 },
    });
  });

  it("counts answer rows of the week by kind and origin", () => {
    const row = db.prepare(
      "INSERT INTO metric_events (name, session_id, started_at, ended_at, origin, detail, censored) VALUES (?, 's', ?, ?, ?, 'host', 0)",
    );
    for (const [name, origin, atMs] of [
      ["answer.message", "hub", MON + 1],
      ["answer.message", "hub", MON + 2],
      ["answer.message", "elsewhere", MON + 3],
      ["answer.launch", "hub", MON + 4],
      ["answer.interrupt", "hub", MON + 5],
      ["answer.message", "hub", MON - 1],
      ["answer.approval", "hub", MON + 6],
    ] as const) {
      row.run(name, atMs, atMs, origin);
    }
    const read = readWeekly(db, week);
    expect(WeeklyMetrics.parse(read)).toEqual(read);
    expect(read.answers).toMatchObject({
      hub: 5,
      elsewhere: 1,
      hubSharePct: 83.3,
      byKind: [
        { kind: "message", hub: 2, elsewhere: 1 },
        { kind: "interrupt", hub: 1, elsewhere: 0 },
        { kind: "launch", hub: 1, elsewhere: 0 },
        { kind: "continue", hub: 0, elsewhere: 0 },
        { kind: "approval", hub: 1, elsewhere: 0 },
        { kind: "question", hub: 0, elsewhere: 0 },
      ],
    });
  });

  it("FB-74: answers.byDay and turns bucket by local day, with the device split", () => {
    const day = (i: number, hour = 12) => {
      const [y, m, d] = weekDates(week.from)[i]?.split("-").map(Number) ?? [];
      return new Date(y as number, (m as number) - 1, d, hour).getTime();
    };
    const answer = db.prepare(
      "INSERT INTO metric_events (name, session_id, started_at, ended_at, origin, detail, censored, device_kind) VALUES (?, 's', ?, ?, ?, NULL, 0, ?)",
    );
    for (const [name, atMs, origin, kind] of [
      ["answer.message", day(0), "hub", "desk"],
      ["answer.approval", day(0, 13), "hub", "phone"],
      ["answer.message", day(0, 14), "elsewhere", null],
      ["answer.question", day(2), "hub", "remote"],
      ["answer.message", day(6, 23), "hub", null],
    ] as const) {
      answer.run(name, atMs, atMs, origin, kind);
    }
    const turn = db.prepare(
      "INSERT INTO metric_events (name, session_id, started_at, ended_at, origin, censored) VALUES ('turn.end', 's', ?, ?, ?, 0)",
    );
    for (const [atMs, origin] of [
      [day(1), "hub"],
      [day(1, 15), "elsewhere"],
      [day(1, 16), "elsewhere"],
      [day(4), "hub"],
    ] as const) {
      turn.run(atMs, atMs, origin);
    }
    const read = readWeekly(db, week);
    expect(WeeklyMetrics.parse(read)).toEqual(read);
    const days = read.answers.byDay ?? [];
    expect(days.map((d) => d.date)).toEqual([
      "2026-11-30",
      "2026-12-01",
      "2026-12-02",
      "2026-12-03",
      "2026-12-04",
      "2026-12-05",
      "2026-12-06",
    ]);
    expect(days[0]).toEqual({
      date: "2026-11-30",
      hub: 2,
      elsewhere: 1,
      byDevice: { desk: 1, remote: 0, phone: 1 },
    });
    expect(days[2]).toMatchObject({ hub: 1, byDevice: { remote: 1 } });
    expect(days[6]).toMatchObject({ hub: 1, byDevice: { desk: 0, remote: 0, phone: 0 } });
    expect(days.reduce((n, d) => n + d.hub + d.elsewhere, 0)).toBe(
      read.answers.hub + read.answers.elsewhere,
    );
    expect(read.turns).toEqual({
      total: 4,
      byOrigin: { hub: 2, elsewhere: 2 },
      byDay: [
        { date: "2026-11-30", hub: 0, elsewhere: 0 },
        { date: "2026-12-01", hub: 1, elsewhere: 2 },
        { date: "2026-12-02", hub: 0, elsewhere: 0 },
        { date: "2026-12-03", hub: 0, elsewhere: 0 },
        { date: "2026-12-04", hub: 1, elsewhere: 0 },
        { date: "2026-12-05", hub: 0, elsewhere: 0 },
        { date: "2026-12-06", hub: 0, elsewhere: 0 },
      ],
    });
  });

  it("FB-74: p90 per waitingFor is the nearest rank of the uncensored episodes", () => {
    for (const ms of [1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10_000]) {
      wait(MON + ms, ms, "permission_prompt");
    }
    wait(MON + 50_000, 99_000, "permission_prompt", 1);
    const found = readWeekly(db, week).waits.byWaitingFor.find(
      (w) => w.waitingFor === "permission_prompt",
    );
    expect(found).toMatchObject({ count: 10, medianMs: 5000, p90Ms: 9000 });
  });

  it("req 3: the attention block takes waits of answered rows, desk rows and resolutions", () => {
    db.prepare(
      "INSERT INTO projects (id, root_path, name, color, created_at, updated_at) VALUES ('prj_1', '/p', 'p', '#46A758', 0, 0)",
    ).run();
    db.prepare(
      "INSERT INTO sessions (session_id, project_id, cwd, origin, state, state_since, activity_kind, activity_since, live, holder, first_seen_at, last_activity_at, updated_at) VALUES ('s', 'prj_1', '/p', 'cli', 'asleep', 0, 'sleeping', 0, 1, 'none', 0, 0, 0)",
    ).run();
    let n = 0;
    const att = (
      kind: string,
      state: string,
      opened: number,
      waitMs: number | null,
      desk: number,
    ) => {
      n += 1;
      db.prepare(
        "INSERT INTO attention_requests (id, session_id, project_id, kind, tool_name, channel, state, opened_at, resolved_at, desk) VALUES (?, 's', 'prj_1', ?, 'Bash', 'host', ?, ?, ?, ?)",
      ).run(`att_${n}`, kind, state, opened, waitMs === null ? null : opened + waitMs, desk);
    };
    att("permission", "answered_in_hub", MON + 10, 1000, 1);
    att("permission", "answered_in_hub", MON + 20, 3000, 1);
    att("permission", "answered_elsewhere", MON + 30, 5000, 0);
    att("question", "answered_in_hub", MON + 40, 2000, 0);
    att("question", "gone", MON + 50, 9000, 1); // gone: counted in byResolution only
    att("permission", "open", MON + 60, null, 1); // open: left out
    att("permission", "answered_in_hub", MON - 5, 100, 1); // last week
    const read = readWeekly(db, week);
    expect(WeeklyMetrics.parse(read)).toEqual(read);
    expect(read.attention).toEqual({
      count: 4,
      medianMs: 2000,
      p90Ms: 5000,
      deskCount: 2,
      deskMedianMs: 1000,
      byKind: [
        { kind: "permission", count: 3, medianMs: 3000 },
        { kind: "question", count: 1, medianMs: 2000 },
      ],
      byResolution: { answered_in_hub: 3, answered_elsewhere: 1, gone: 1 },
    });
  });

  it("computes every number from the seeded store", () => {
    // Freshness: two hours of one (type, source) add up; the previous week is left out.
    freshness(MON, "poll", { count: 6, max: 2400, b: { b250: 3, b1000: 2, b3000: 1 } });
    freshness(MON + HOUR_MS, "poll", { count: 4, max: 12_000, b: { b2000: 3, b_over: 1 } });
    freshness(MON, "hook:PermissionRequest", { count: 2, max: 30, b: { b100: 2 } });
    freshness(MON - HOUR_MS, "poll", { count: 100, max: 99_000, b: { b_over: 100 } });
    // Waits: five uncensored (two kinds), one censored, one open, one from the week before.
    wait(MON + 1000, 1000, "permission_prompt");
    wait(MON + 2000, 2000, "permission_prompt");
    wait(MON + 3000, 3000, "question");
    wait(MON + 4000, 4000, "permission_prompt");
    wait(MON + 5000, 10_000, null);
    wait(MON + 6000, 50_000, "question", 1);
    wait(MON + 7000, null, "permission_prompt");
    wait(MON - 60_000, 500, "permission_prompt");
    // Load: hour 1 has 2 samples, hour 2 has 1; one sample from the week before.
    load(MON + 60_000, 600, 1200, 100_000_000, 10);
    load(MON + 120_000, 1800, 1800, 140_000_001, 9);
    load(MON + HOUR_MS + 60_000, 300, 3000, 90_000_000, 2);
    load(MON - 60_000, 60_000, 60_000, 999_000_000, 50);
    // Reconciles: start and wake in the week, one still open, one the week before.
    db.exec(`INSERT INTO metric_events (name, started_at, ended_at, detail) VALUES
      ('core.reconcile', ${MON + 10}, ${MON + 430}, 'start'),
      ('core.reconcile', ${MON + HOUR_MS}, ${MON + HOUR_MS + 1250}, 'wake'),
      ('core.reconcile', ${MON + 2 * HOUR_MS}, NULL, 'wake'),
      ('core.reconcile', ${MON - 10}, ${MON - 5}, 'start')`);

    const read = readWeekly(db, week);
    expect(WeeklyMetrics.parse(read)).toEqual(read);
    expect(read.freshness).toEqual([
      {
        eventType: "session.updated",
        source: "hook:PermissionRequest",
        count: 2,
        p50Ms: 100,
        p95Ms: 100,
        maxMs: 30,
        within2sPct: 100,
        within5sPct: 100,
      },
      {
        eventType: "session.updated",
        source: "poll",
        count: 10,
        // Ranks 5 (b1000) and 10 (b_over → maxMs).
        p50Ms: 1000,
        p95Ms: 12_000,
        maxMs: 12_000,
        within2sPct: 80,
        within5sPct: 90,
      },
    ]);
    expect(read.waits).toEqual({
      count: 5,
      medianMs: 3000,
      p90Ms: 10_000,
      censored: 1,
      byWaitingFor: [
        { waitingFor: "permission_prompt", count: 3, medianMs: 2000, p90Ms: 4000 },
        { waitingFor: "question", count: 1, medianMs: 3000, p90Ms: 3000 },
        { waitingFor: "unknown", count: 1, medianMs: 10_000, p90Ms: 10_000 },
      ],
    });
    expect(read.load).toEqual({
      hourly: [
        {
          hourStart: iso(MON),
          cpuSelfPct: 2, // 2400 ms over 2 minutes
          cpuPollPct: 2.5, // 3000 ms over 2 minutes
          rssAvgBytes: 120_000_001,
          rssMaxBytes: 140_000_001,
          liveSessionsAvg: 9.5,
        },
        {
          hourStart: iso(MON + HOUR_MS),
          cpuSelfPct: 0.5,
          cpuPollPct: 5,
          rssAvgBytes: 90_000_000,
          rssMaxBytes: 90_000_000,
          liveSessionsAvg: 2,
        },
      ],
      summary: { cpuSelfPctMaxHour: 2, cpuTotalPctMaxHour: 5.5, rssMaxBytes: 140_000_001 },
    });
    expect(read.reconciles).toEqual([
      { at: iso(MON + 10), trigger: "start", durationMs: 420 },
      { at: iso(MON + HOUR_MS), trigger: "wake", durationMs: 1250 },
    ]);
  });

  it("rounds CPU to 0.01 and live sessions to 0.1", () => {
    load(MON + 60_000, 1000, 1, 3, 1);
    load(MON + 120_000, 0, 0, 4, 1);
    load(MON + 180_000, 0, 0, 4, 2);
    const hour = readWeekly(db, week).load.hourly[0];
    expect(hour).toEqual({
      hourStart: iso(MON),
      cpuSelfPct: 0.56, // 1000 / 180 000
      cpuPollPct: 0,
      rssAvgBytes: 4,
      rssMaxBytes: 4,
      liveSessionsAvg: 1.3,
    });
  });
});
