import type { WeeklyMetrics } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ApiError, NetworkError } from "../api/client.ts";
import { formatInteger } from "../i18n/format.ts";
import { t } from "../i18n/uk.ts";
import { MetricsView, metricsFailureText, WeekStepper, weekFromSearch } from "./MetricsPage.tsx";

const METRICS: WeeklyMetrics = {
  week: "2026-W49",
  from: "2026-11-30T00:00:00.000Z",
  to: "2026-12-07T00:00:00.000Z",
  freshness: [
    {
      eventType: "session.updated",
      source: "hook:PermissionRequest",
      count: 7,
      p50Ms: 100,
      p95Ms: 250,
      maxMs: 233,
      within2sPct: 100,
      within5sPct: 100,
    },
    {
      eventType: "session.updated",
      source: "poll",
      count: 3,
      p50Ms: 3000,
      p95Ms: 4321,
      maxMs: 4321,
      within2sPct: 33.3,
      within5sPct: 100,
    },
  ],
  waits: {
    count: 4,
    medianMs: 61234,
    p90Ms: 180001,
    censored: 2,
    byWaitingFor: [
      { waitingFor: "permission_prompt", count: 3, medianMs: 45000 },
      { waitingFor: "question", count: 0, medianMs: null },
    ],
  },
  load: {
    hourly: [
      {
        hourStart: "2026-12-01T10:00:00.000Z",
        cpuSelfPct: 0.42,
        cpuPollPct: 2.97,
        rssAvgBytes: 81234567,
        rssMaxBytes: 90123456,
        liveSessionsAvg: 9.5,
      },
    ],
    summary: { cpuSelfPctMaxHour: 0.42, cpuTotalPctMaxHour: 3.39, rssMaxBytes: 90123456 },
  },
  reconciles: [{ at: "2026-12-01T09:00:00.000Z", trigger: "wake", durationMs: 412 }],
  answers: {
    hub: 5,
    elsewhere: 1,
    hubSharePct: 83.3,
    byKind: [
      { kind: "message", hub: 2, elsewhere: 1 },
      { kind: "interrupt", hub: 1, elsewhere: 0 },
      { kind: "launch", hub: 1, elsewhere: 0 },
      { kind: "continue", hub: 1, elsewhere: 0 },
      { kind: "approval", hub: 3, elsewhere: 1 },
      { kind: "question", hub: 2, elsewhere: 0 },
    ],
  },
  attention: {
    count: 6,
    medianMs: 12_000,
    p90Ms: 75_000,
    deskCount: 4,
    deskMedianMs: 9_000,
    byKind: [
      { kind: "permission", count: 4, medianMs: 15_000 },
      { kind: "question", count: 2, medianMs: null },
    ],
    byResolution: { answered_in_hub: 5, answered_elsewhere: 1, gone: 2 },
  },
  watchdog: {
    episodes: 4,
    flags: 2,
    flagLatencyMedianMs: 541_000,
    flagLatencyP90Ms: 600_000,
    falseAlarms: 1,
    workingDays: 3,
    falseAlarmsPerWorkingDay: 0.33,
    asks: { auto: 1, manual: 2 },
  },
  byDeviceKind: {
    answers: { desk: 3, remote: 1, phone: 2 },
    waitMedianMs: { desk: 9_000, away: null },
  },
};

const cells = (html: string) => [...html.matchAll(/<td>([^<]*)<\/td>/g)].map((m) => m[1]);

describe("metrics view: approvals and questions (E03 story 6 req 3)", () => {
  const rows = (html: string) =>
    [
      ...html.matchAll(
        /<th scope="row">([^<]*)<\/th><td>([^<]*)(?:<!-- -->)?([^<]*)(?:<!-- -->)?([^<]*)<\/td>/g,
      ),
    ].map((m) => [m[1], `${m[2]}${m[3]}${m[4]}`]);

  it("shows count, medians, p90, desk, kinds and resolutions; waits as minutes:seconds", () => {
    const html = renderToStaticMarkup(<MetricsView metrics={METRICS} defaultView="table" />);
    expect(html).toContain(`${t("metrics.approvals")}</h2>`);
    expect(rows(html)).toEqual([
      [t("metrics.answeredRequests"), "6"],
      [t("metrics.waitMedian"), "0:12"],
      [t("metrics.waitP90"), "1:15"],
      [t("metrics.deskCount"), "4"],
      [t("metrics.deskWaitMedian"), "0:09"],
      [t("metrics.kindRow", { kind: t("notify.kind.permission") }), "4, 0:15"],
      [t("metrics.kindRow", { kind: t("notify.kind.question") }), "2, —"],
      [t("metrics.resolvedHub"), "5"],
      [t("metrics.resolvedElsewhere"), "1"],
      [t("metrics.goneBeforeAnswer"), "2"],
      [t("metrics.answersDesk"), "3"],
      [t("metrics.answersRemote"), "1"],
      [t("metrics.answersPhone"), "2"],
      [t("metrics.deskWaitMedian"), "0:09"],
      [t("metrics.awayWaitMedian"), "—"],
    ]);
  });

  it("renders the By device table", () => {
    const html = renderToStaticMarkup(<MetricsView metrics={METRICS} defaultView="table" />);
    expect(html).toContain('data-testid="device-kind-table"');
  });

  it("lists approval and question in the answers table", () => {
    const html = renderToStaticMarkup(<MetricsView metrics={METRICS} defaultView="table" />);
    expect(cells(html)).toEqual(
      expect.arrayContaining(["схвалення", "3", "1", "питання", "2", "0"]),
    );
  });

  it("shows no data as zeros and dashes", () => {
    const html = renderToStaticMarkup(
      <MetricsView
        defaultView="table"
        metrics={{
          ...METRICS,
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
        }}
      />,
    );
    expect(rows(html)[1]).toEqual([t("metrics.waitMedian"), "—"]);
    expect(rows(html)[0]).toEqual([t("metrics.answeredRequests"), "0"]);
  });
});

describe("metrics view: subagent watchdog (story 4.4 req 3)", () => {
  const rows = (html: string) =>
    [...html.matchAll(/<dt>([^<]*)<\/dt><dd>([^<]*)<\/dd>/g)].map((m) => [m[1], m[2]]);

  it("shows the block's numbers, latencies as minutes:seconds", () => {
    const html = renderToStaticMarkup(<MetricsView metrics={METRICS} defaultView="table" />);
    expect(html).toContain(`${t("metrics.watchdog")}</h2>`);
    expect(rows(html)).toEqual([
      [t("metrics.episodes"), "4"],
      [t("metrics.flags"), "2"],
      [t("metrics.flagLatencyMedian"), "9:01"],
      [t("metrics.flagLatencyP90"), "10:00"],
      [t("metrics.falseAlarms"), "1"],
      [t("metrics.workingDays"), "3"],
      [t("metrics.falseAlarmsPerDay"), "0,33"],
      [t("metrics.asksAuto"), "1"],
      [t("metrics.asksManual"), "2"],
    ]);
  });

  it("shows null as a dash", () => {
    const empty = {
      ...METRICS,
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
    };
    const html = renderToStaticMarkup(<MetricsView metrics={empty} defaultView="table" />);
    expect(
      rows(html)
        .filter(([, value]) => value === "—")
        .map(([label]) => label),
    ).toEqual([
      t("metrics.flagLatencyMedian"),
      t("metrics.flagLatencyP90"),
      t("metrics.falseAlarmsPerDay"),
    ]);
  });
});

describe("metrics view", () => {
  it("renders every table with the core's numbers verbatim", () => {
    const html = renderToStaticMarkup(<MetricsView metrics={METRICS} defaultView="table" />);
    for (const heading of [
      t("metrics.answers"),
      t("metrics.freshness"),
      t("metrics.waits"),
      t("metrics.load"),
    ]) {
      expect(html).toContain(`${heading}</h2>`);
    }
    const values = cells(html);
    // Answers: the totals line and one row per kind.
    expect(html).toContain(t("metrics.answersSummary", { hub: 5, elsewhere: 1, share: "83,3 %" }));
    expect(values).toEqual(
      expect.arrayContaining(["повідомлення", "2", "1", "переривання", "запуск", "продовження"]),
    );
    // Freshness rows.
    expect(values).toEqual(
      expect.arrayContaining(["hook:PermissionRequest", "7", "100", "250", "233"]),
    );
    expect(values).toEqual(expect.arrayContaining(["poll", "3000", "4321", "33,3"]));
    // Waits: overall, then per waitingFor; a null median is a dash.
    expect(values).toEqual(expect.arrayContaining([t("metrics.all"), "4", "61234", "180001", "2"]));
    expect(values).toEqual(
      expect.arrayContaining([
        t("waitingFor.permission_prompt"),
        "45000",
        t("waitingFor.question"),
        "—",
      ]),
    );
    // Load: CPU percentages as sent; bytes as MB with the exact value on hover.
    expect(values).toEqual(expect.arrayContaining(["0,42", "2,97", "9,5"]));
    expect(html).toContain(
      `<span title="${t("metrics.bytes", { bytes: formatInteger(81234567) })}">81,2 МБ</span>`,
    );
    expect(html).toContain(t("metrics.loadSummary", { self: "0,42", total: "3,39" }));
    expect(html).toContain(
      `<span title="${t("metrics.bytes", { bytes: formatInteger(90123456) })}">90,1 МБ</span>`,
    );
    // Reconciles: a closed details with the count.
    expect(html).toContain(t("metrics.reconcilesCount", { n: 1 }));
    expect(values).toEqual(expect.arrayContaining(["wake", "412"]));
  });

  it("says so when a week has no data", () => {
    const empty: WeeklyMetrics = {
      ...METRICS,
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
        byKind: [{ kind: "message", hub: 0, elsewhere: 0 }],
      },
    };
    const html = renderToStaticMarkup(<MetricsView metrics={empty} defaultView="table" />);
    expect(html).toContain(t("metrics.answersSummary", { hub: 0, elsewhere: 0, share: "—" }));
    expect(html).toContain(t("metrics.noSamples"));
    expect(html).toContain(t("metrics.noLoad"));
    expect(html).toContain(t("metrics.noReconciles"));
    const withoutAttention = html.replace(/<table class="attention-table"[^>]*>.*?<\/table>/gs, "");
    expect(cells(withoutAttention)).toEqual([
      "повідомлення",
      "0",
      "0",
      t("metrics.all"),
      "0",
      "—",
      "—",
      "0",
    ]);
  });

  it("explains failures by code", () => {
    expect(metricsFailureText(new ApiError(400, "bad_request", "m"))).toContain("(bad_request)");
    expect(metricsFailureText(new ApiError(401, "token_expired", "m"))).toBe(
      "Ядро відхилило запит (token_expired).",
    );
    expect(metricsFailureText(new NetworkError("x"))).toBe(t("errors.networkDown"));
  });
});

describe("metrics view: chart view (FB-74 S6-S8)", () => {
  const chart = () => renderToStaticMarkup(<MetricsView metrics={METRICS} />);

  it("opens on the charts, each card with a pressed-less table toggle", () => {
    const html = chart();
    // Only the closed reconciles details holds a table.
    expect(html.replace(/<details.*<\/details>/s, "")).not.toContain("<table");
    expect(
      html.match(new RegExp(`aria-pressed="false"[^>]*>${t("metrics.viewTable")}`, "g")),
    ).toHaveLength(7);
    const table = renderToStaticMarkup(<MetricsView metrics={METRICS} defaultView="table" />);
    expect(table.match(/aria-pressed="true"/g)).toHaveLength(7);
    expect(table).toContain("<table");
  });

  it("shows the hero share and KPI tiles with the core's values, a dash for null", () => {
    const html = chart();
    expect(html).toContain('<span class="tile-value">83,3 %</span>');
    expect(html).toContain('<span class="tile-value">0:12</span>');
    expect(html).toContain('<span class="tile-value">1:15</span>');
    expect(html).toContain('<span class="tile-value">0,33</span>');
    const none = renderToStaticMarkup(
      <MetricsView metrics={{ ...METRICS, answers: { ...METRICS.answers, hubSharePct: null } }} />,
    );
    expect(none).toContain('<span class="tile-value">—</span>');
    expect(none).toContain(`title="${t("metrics.noData")}"`);
  });

  it("gives every chart an aria-label summary with the exact numbers", () => {
    const html = chart();
    expect(html).toContain(
      `aria-label="${
        t("metrics.chartLabel", {
          title: t("metrics.answersByKind"),
          summary: [
            t("metrics.answerKindTooltip", { kind: "схвалення", hub: 3, elsewhere: 1 }),
          ].join(""),
        }).split(";")[0]
      }`,
    );
    for (const svg of html.matchAll(/<svg[^>]*>/g)) {
      expect(svg[0]).toContain('role="img"');
      expect(svg[0]).toContain("aria-label=");
    }
  });

  it("sorts the answers by total and keeps every value label visible", () => {
    const html = chart();
    const kinds = [...html.matchAll(/class="chart-row-label">([^<]*)</g)].map((m) => m[1]);
    expect(kinds.slice(0, 3)).toEqual(["схвалення", "повідомлення", "питання"]);
    expect(html).toContain('<span class="chart-row-value">4</span>');
  });

  it("flags slow freshness rows with an icon and the word", () => {
    const html = chart();
    expect(html).toContain(t("metrics.slow"));
    expect(html.match(/chart-flag/g)).toHaveLength(1);
  });

  it("draws the load as two small multiples sharing one x axis, never a second y axis", () => {
    const html = chart();
    expect(html.match(/class="chart line-chart"/g)).toHaveLength(2);
    expect(html).toContain(t("metrics.lineCore"));
    expect(html).toContain(t("metrics.linePoll"));
    expect(html).toContain('class="chart-area"');
  });

  it("shows one muted line instead of an empty chart", () => {
    const empty: WeeklyMetrics = {
      ...METRICS,
      answers: { hub: 0, elsewhere: 0, hubSharePct: null, byKind: [] },
      freshness: [],
      load: {
        hourly: [],
        summary: { cpuSelfPctMaxHour: 0, cpuTotalPctMaxHour: 0, rssMaxBytes: 0 },
      },
    };
    const html = renderToStaticMarkup(<MetricsView metrics={empty} />);
    expect(html).toContain(t("metrics.noSamples"));
    expect(html).toContain(t("metrics.noLoad"));
  });
});

describe("week stepper and the ?week= address", () => {
  it("reads the week from the query", () => {
    expect(weekFromSearch("?week=2026-W51")).toBe("2026-W51");
    expect(weekFromSearch("")).toBe("");
  });

  it("disables next and hides 'this week' on the current week", () => {
    const now = renderToStaticMarkup(
      <WeekStepper week="2026-W51" current="2026-W51" onChange={() => {}} />,
    );
    expect(now).toMatch(
      new RegExp(
        `aria-label="${t("metrics.nextWeek")}"[^>]*disabled|disabled[^>]*aria-label="${t("metrics.nextWeek")}"`,
      ),
    );
    expect(now).not.toContain(t("metrics.thisWeek"));
    expect(now).toContain("14–20 груд. 2026");
    const past = renderToStaticMarkup(
      <WeekStepper week="2026-W49" current="2026-W51" onChange={() => {}} />,
    );
    expect(past).not.toMatch(new RegExp(`aria-label="${t("metrics.nextWeek")}"[^>]*disabled`));
    expect(past).toContain(t("metrics.thisWeek"));
  });
});
