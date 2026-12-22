import type { TrendMetrics, WeeklyMetrics } from "@agent-hub/contract";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { ApiError, NetworkError } from "../api/client.ts";
import { fetchMetricsTrend, fetchWeeklyMetrics } from "../api/metrics.ts";
import { session } from "../auth/session.ts";
import { BarList, type BarRowData } from "../components/charts/BarList.tsx";
import { LineChart } from "../components/charts/LineChart.tsx";
import { SegmentedBar } from "../components/charts/SegmentedBar.tsx";
import { Sparkline } from "../components/charts/Sparkline.tsx";
import { type ColumnData, StackedColumns } from "../components/charts/StackedColumns.tsx";
import { SettingsCard } from "../components/SettingsCard.tsx";
import {
  formatHourStamp,
  formatInteger,
  formatMegabytes,
  formatNumber,
  formatWeekday,
} from "../i18n/format.ts";
import { openLabel, t, waitingForLabel } from "../i18n/uk.ts";
import { linkTo, navigate, useSearch } from "../router.ts";
import { absoluteTime } from "./HistoryPage.tsx";
import { formatWeekRange, isoWeekOf, shiftWeek } from "./metrics-week.ts";

/** What a failed weekly read means to the user; the core's code is always shown. */
export function metricsFailureText(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "bad_request") {
      return t("errors.withCode", { text: t("errors.metrics.bad_request"), code: error.code });
    }
    return t("errors.withCode", { text: t("errors.coreRefused"), code: error.code });
  }
  if (error instanceof NetworkError) return t("errors.networkDown");
  return t("errors.generic");
}

/** A whole number as the core sent it, a fraction with the decimal comma. */
function plain(value: number): string {
  return Number.isInteger(value) ? String(value) : formatNumber(value);
}

/** A number as the core sent it; null (no data) as a dash. */
function num(value: number | null): string {
  return value === null ? "—" : plain(value);
}

/** Milliseconds as `m:ss` (a flag latency); null as a dash. */
function minutesSeconds(ms: number | null): string {
  if (ms === null) return "—";
  const total = Math.round(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/** Bytes as MB for reading, with the core's exact value on hover. */
function Bytes({ value }: { value: number }) {
  return (
    <span title={t("metrics.bytes", { bytes: formatInteger(value) })}>
      {formatMegabytes(value)}
    </span>
  );
}

export type MetricsViewMode = "chart" | "table";

/** A stat tile: a figure with its label; null shows a dash and "немає даних" on hover. */
function Tile({
  label,
  value,
  hero = false,
  title,
  children,
}: {
  label: string;
  value: string;
  hero?: boolean;
  title?: string;
  children?: ReactNode;
}) {
  const missing = value === "—";
  return (
    <div className={hero ? "tile tile-hero" : "tile"} title={missing ? t("metrics.noData") : title}>
      <span className="tile-value">{value}</span>
      <span className="tile-label">{label}</span>
      {children}
    </div>
  );
}

/**
 * One section card: the chart view by default and the "Таблиця" toggle in the head, which swaps
 * the chart for the plain table markup (every number the core sent stays inspectable).
 */
function Section({
  title,
  note,
  defaultView,
  chart,
  table,
}: {
  title: string;
  note?: string;
  defaultView: MetricsViewMode;
  chart: ReactNode;
  table: ReactNode;
}) {
  const [view, setView] = useState<MetricsViewMode>(defaultView);
  return (
    <SettingsCard
      title={title}
      note={note}
      actions={
        <button
          type="button"
          className="btn-ghost btn-sm"
          aria-pressed={view === "table"}
          onClick={() => setView(view === "table" ? "chart" : "table")}
        >
          {t("metrics.viewTable")}
        </button>
      }
    >
      {view === "table" ? <div className="metrics">{table}</div> : chart}
    </SettingsCard>
  );
}

/** A calendar day `YYYY-MM-DD` as a local date (the core bucketed it by the Mac's local time). */
function localDay(date: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1);
}

/** An 8-week sparkline of one trend figure; absent when the trend is. */
function trendSpark(
  trend: TrendMetrics | null | undefined,
  pick: (week: TrendMetrics[number]) => number | null,
  title: string,
  format: (value: number) => string,
): ReactNode {
  if (!trend || trend.length === 0) return null;
  const text = (i: number): string => {
    const week = trend[i];
    const value = week ? pick(week) : null;
    return t("metrics.trendShareTooltip", {
      week: week?.week.slice(5) ?? "",
      value: value === null ? "—" : format(value),
    });
  };
  return (
    <Sparkline
      values={trend.map(pick)}
      tooltip={text}
      ariaLabel={t("metrics.chartLabel", {
        title,
        summary: trend.map((_, i) => text(i)).join("; "),
      })}
    />
  );
}

const ANSWER_LEGEND = [
  { series: "1", label: t("metrics.hub") },
  { series: "neutral", label: t("metrics.elsewhere") },
] as const;

function answersChart(answers: WeeklyMetrics["answers"], trend?: TrendMetrics | null): ReactNode {
  const total = answers.hub + answers.elsewhere;
  if (total === 0) return <p className="muted">{t("metrics.noSamples")}</p>;
  const rows: BarRowData[] = [...answers.byKind]
    .sort((a, b) => b.hub + b.elsewhere - (a.hub + a.elsewhere))
    .map((row) => {
      const kind = openLabel("metrics.answerKind", row.kind);
      return {
        key: row.kind,
        label: kind,
        segments: [
          { key: "hub", value: row.hub, series: "1" },
          { key: "elsewhere", value: row.elsewhere, series: "neutral" },
        ],
        valueText: String(row.hub + row.elsewhere),
        tooltip: t("metrics.answerKindTooltip", {
          kind,
          hub: row.hub,
          elsewhere: row.elsewhere,
        }),
      };
    });
  const summary = rows.map((row) => row.tooltip).join("; ");
  return (
    <>
      <Tile
        hero
        label={t("metrics.shareLabel")}
        value={answers.hubSharePct === null ? "—" : `${plain(answers.hubSharePct)} %`}
        title={t("metrics.shareOf", { hub: answers.hub, total })}
      >
        {trendSpark(
          trend,
          (week) => week.hubSharePct,
          t("metrics.trendShare"),
          (v) => `${plain(v)} %`,
        )}
      </Tile>
      <SegmentedBar
        ariaLabel={t("metrics.chartLabel", {
          title: t("metrics.answers"),
          summary: t("metrics.shareOf", { hub: answers.hub, total }),
        })}
        segments={[
          { key: "hub", label: t("metrics.hub"), value: answers.hub, series: "1" },
          {
            key: "elsewhere",
            label: t("metrics.elsewhere"),
            value: answers.elsewhere,
            series: "neutral",
          },
        ]}
      />
      <BarList
        rows={rows}
        legend={[...ANSWER_LEGEND]}
        ariaLabel={t("metrics.chartLabel", { title: t("metrics.answersByKind"), summary })}
      />
    </>
  );
}

function attentionChart(
  attention: WeeklyMetrics["attention"],
  trend?: TrendMetrics | null,
): ReactNode {
  const resolution = attention.byResolution;
  const kinds: BarRowData[] = [...attention.byKind]
    .sort((a, b) => b.count - a.count)
    .map((row) => {
      const kind = openLabel("notify.kind", row.kind);
      return {
        key: row.kind,
        label: kind,
        segments: [{ key: "count", value: row.count, series: "1" }],
        valueText: String(row.count),
        note: t("metrics.medianNote", { value: minutesSeconds(row.medianMs) }),
        tooltip: t("metrics.kindTooltip", {
          kind,
          count: row.count,
          median: minutesSeconds(row.medianMs),
        }),
      };
    });
  const resolutionText = [
    `${t("metrics.resolvedHub")} ${resolution.answered_in_hub}`,
    `${t("metrics.resolvedElsewhere")} ${resolution.answered_elsewhere}`,
    `${t("metrics.goneBeforeAnswer")} ${resolution.gone}`,
  ].join("; ");
  return (
    <>
      <div className="tiles">
        <Tile label={t("metrics.tileMedian")} value={minutesSeconds(attention.medianMs)}>
          {trendSpark(
            trend,
            (week) => week.attentionMedianMs,
            t("metrics.trendMedian"),
            minutesSeconds,
          )}
        </Tile>
        <Tile label={t("metrics.tileP90")} value={minutesSeconds(attention.p90Ms)} />
        <Tile label={t("metrics.tileDesk")} value={minutesSeconds(attention.deskMedianMs)} />
      </div>
      {attention.count === 0 ? (
        <p className="muted">{t("metrics.noSamples")}</p>
      ) : (
        <>
          <SegmentedBar
            tall
            ariaLabel={t("metrics.chartLabel", {
              title: t("metrics.requestsByResolution"),
              summary: resolutionText,
            })}
            segments={[
              {
                key: "hub",
                label: t("metrics.resolvedHub"),
                value: resolution.answered_in_hub,
                series: "1",
              },
              {
                key: "elsewhere",
                label: t("metrics.resolvedElsewhere"),
                value: resolution.answered_elsewhere,
                series: "2",
              },
              {
                key: "gone",
                label: t("metrics.goneBeforeAnswer"),
                value: resolution.gone,
                series: "neutral",
              },
            ]}
          />
          <BarList
            rows={kinds}
            ariaLabel={t("metrics.chartLabel", {
              title: t("metrics.requestsByKind"),
              summary: kinds.map((row) => row.tooltip).join("; "),
            })}
          />
        </>
      )}
    </>
  );
}

function deviceChart(
  device: WeeklyMetrics["byDeviceKind"],
  byDay?: WeeklyMetrics["answers"]["byDay"],
): ReactNode {
  const answers = device.answers;
  const rows: BarRowData[] = [
    { key: "desk", label: t("metrics.deviceDesk"), count: answers.desk },
    { key: "remote", label: t("metrics.deviceRemote"), count: answers.remote },
    { key: "phone", label: t("metrics.devicePhone"), count: answers.phone },
  ].map((row) => ({
    key: row.key,
    label: row.label,
    segments: [{ key: "count", value: row.count, series: "1" }],
    valueText: String(row.count),
    tooltip: `${row.label}: ${row.count}`,
  }));
  return (
    <>
      <BarList
        rows={rows}
        ariaLabel={t("metrics.chartLabel", {
          title: t("metrics.deviceAnswers"),
          summary: rows.map((row) => row.tooltip).join("; "),
        })}
      />
      <p className="small">
        {t("metrics.waitDeskFigure", { value: minutesSeconds(device.waitMedianMs.desk) })} ·{" "}
        {t("metrics.waitAwayFigure", { value: minutesSeconds(device.waitMedianMs.away) })}
      </p>
      {byDay && byDay.length > 0 && answersByDayChart(byDay)}
    </>
  );
}

function answersByDayChart(byDay: NonNullable<WeeklyMetrics["answers"]["byDay"]>): ReactNode {
  const columns: ColumnData[] = byDay.map((day) => {
    const label = formatWeekday(localDay(day.date));
    const { desk, remote, phone } = day.byDevice;
    return {
      key: day.date,
      label,
      parts: [
        { key: "desk", series: "1", value: desk },
        { key: "remote", series: "2", value: remote },
        { key: "phone", series: "3", value: phone },
      ],
      tooltip: t("metrics.dayTooltip", { day: label, desk, remote, phone }),
    };
  });
  return (
    <>
      <p className="small muted">{t("metrics.answersByDay")}</p>
      <StackedColumns
        columns={columns}
        legend={[
          { series: "1", label: t("metrics.deviceDesk") },
          { series: "2", label: t("metrics.deviceRemote") },
          { series: "3", label: t("metrics.devicePhone") },
        ]}
        ariaLabel={t("metrics.chartLabel", {
          title: t("metrics.answersByDay"),
          summary: columns.map((c) => c.tooltip).join("; "),
        })}
      />
    </>
  );
}

function turnsChart(turns: NonNullable<WeeklyMetrics["turns"]>): ReactNode {
  if (turns.total === 0 || turns.byDay.length === 0) {
    return <p className="muted">{t("metrics.noSamples")}</p>;
  }
  const days = turns.byDay.map((day) => localDay(day.date));
  const labels = days.map((day) => formatWeekday(day));
  const tooltip = (i: number): string => {
    const day = turns.byDay[i];
    return day
      ? t("metrics.turnsTooltip", {
          day: labels[i] ?? day.date,
          hub: day.hub,
          elsewhere: day.elsewhere,
        })
      : "";
  };
  const times = days.map((day) => day.getTime());
  return (
    <LineChart
      times={times}
      t0={times[0] ?? 0}
      t1={times[times.length - 1] ?? 1}
      xTicks={times.map((at, i) => ({ t: at, label: labels[i] ?? "" }))}
      formatTick={plain}
      tooltip={tooltip}
      gapMs={DAY * 1.5}
      ariaLabel={t("metrics.chartLabel", {
        title: t("metrics.turnsByDay"),
        summary: turns.byDay.map((_, i) => tooltip(i)).join("; "),
      })}
      lines={[
        { key: "hub", name: t("metrics.hub"), series: "1", values: turns.byDay.map((d) => d.hub) },
        {
          key: "elsewhere",
          name: t("metrics.elsewhere"),
          series: "neutral",
          values: turns.byDay.map((d) => d.elsewhere),
        },
      ]}
    />
  );
}

function watchdogChart(watchdog: WeeklyMetrics["watchdog"]): ReactNode {
  const asks = watchdog.asks;
  return (
    <>
      <div className="tiles">
        <Tile label={t("metrics.tileFlags")} value={String(watchdog.flags)} />
        <Tile
          label={t("metrics.tileLatency")}
          value={minutesSeconds(watchdog.flagLatencyMedianMs)}
        />
        <Tile label={t("metrics.tileFalseAlarms")} value={num(watchdog.falseAlarmsPerWorkingDay)} />
      </div>
      <p className="small muted">{t("metrics.asksHeading")}</p>
      <SegmentedBar
        ariaLabel={t("metrics.chartLabel", {
          title: t("metrics.asksHeading"),
          summary: `${t("metrics.asksAutoShort")} ${asks.auto}; ${t("metrics.asksManualShort")} ${asks.manual}`,
        })}
        segments={[
          { key: "auto", label: t("metrics.asksAutoShort"), value: asks.auto, series: "1" },
          { key: "manual", label: t("metrics.asksManualShort"), value: asks.manual, series: "2" },
        ]}
      />
    </>
  );
}

function waitsChart(waits: WeeklyMetrics["waits"]): ReactNode {
  const rows: BarRowData[] = waits.byWaitingFor
    .filter((row) => row.medianMs !== null)
    .sort((a, b) => (b.medianMs ?? 0) - (a.medianMs ?? 0))
    .map((row) => {
      const label = waitingForLabel(row.waitingFor);
      const median = minutesSeconds(row.medianMs);
      return {
        key: row.waitingFor,
        label,
        segments: [{ key: "median", value: row.medianMs ?? 0, series: "1" }],
        valueText: median,
        note: t("metrics.countNote", { n: row.count }),
        tooltip: `${label}: ${median} (${formatInteger(row.medianMs ?? 0)} мс), ${
          row.p90Ms === undefined || row.p90Ms === null
            ? ""
            : `${t("metrics.p90Note", { value: minutesSeconds(row.p90Ms) })}, `
        }${t("metrics.countNote", { n: row.count })}`,
      };
    });
  return (
    <>
      <p className="small">
        {t("metrics.waitsSummary", {
          count: waits.count,
          median: minutesSeconds(waits.medianMs),
          p90: minutesSeconds(waits.p90Ms),
          censored: waits.censored,
        })}
      </p>
      {rows.length === 0 ? (
        <p className="muted">{t("metrics.noSamples")}</p>
      ) : (
        <BarList
          rows={rows}
          ariaLabel={t("metrics.chartLabel", {
            title: t("metrics.waitsByCategory"),
            summary: rows.map((row) => row.tooltip).join("; "),
          })}
        />
      )}
    </>
  );
}

const DAY = 86_400_000;

function loadChart(metrics: WeeklyMetrics): ReactNode {
  const { load } = metrics;
  const summary = (
    <p className="small">
      {t("metrics.loadSummary", {
        self: plain(load.summary.cpuSelfPctMaxHour),
        total: plain(load.summary.cpuTotalPctMaxHour),
      })}
      <Bytes value={load.summary.rssMaxBytes} />.
    </p>
  );
  if (load.hourly.length === 0) {
    return (
      <>
        {summary}
        <p className="muted">{t("metrics.noLoad")}</p>
      </>
    );
  }
  const t0 = Date.parse(metrics.from);
  const t1 = Date.parse(metrics.to);
  const times = load.hourly.map((hour) => Date.parse(hour.hourStart));
  const xTicks = Array.from({ length: 7 }, (_, i) => {
    const at = t0 + i * DAY;
    return { t: at, label: formatWeekday(at) };
  });
  const tooltip = (i: number): string => {
    const hour = load.hourly[i];
    if (!hour) return "";
    return t("metrics.loadTooltip", {
      stamp: formatHourStamp(hour.hourStart),
      core: plain(hour.cpuSelfPct),
      poll: plain(hour.cpuPollPct),
      rss: formatMegabytes(hour.rssMaxBytes),
      sessions: plain(hour.liveSessionsAvg),
    });
  };
  const summaryLabel = (title: string) =>
    t("metrics.chartLabel", {
      title,
      summary: `${formatHourStamp(times[0] ?? t0)} – ${formatHourStamp(times[times.length - 1] ?? t1)}`,
    });
  return (
    <>
      {summary}
      <p className="small muted">{t("metrics.cpuChart")}</p>
      <LineChart
        times={times}
        t0={t0}
        t1={t1}
        xTicks={xTicks}
        formatTick={plain}
        tooltip={tooltip}
        ariaLabel={summaryLabel(t("metrics.cpuChart"))}
        lines={[
          {
            key: "core",
            name: t("metrics.lineCore"),
            series: "1",
            values: load.hourly.map((hour) => hour.cpuSelfPct),
          },
          {
            key: "poll",
            name: t("metrics.linePoll"),
            series: "2",
            values: load.hourly.map((hour) => hour.cpuPollPct),
          },
        ]}
      />
      <p className="small muted">{t("metrics.rssChart")}</p>
      <LineChart
        area
        times={times}
        t0={t0}
        t1={t1}
        xTicks={xTicks}
        formatTick={plain}
        tooltip={tooltip}
        ariaLabel={summaryLabel(t("metrics.rssChart"))}
        lines={[
          {
            key: "rss",
            name: t("metrics.lineMemory"),
            series: "1",
            values: load.hourly.map((hour) => hour.rssMaxBytes / 1_000_000),
          },
        ]}
      />
    </>
  );
}

function freshnessChart(freshness: WeeklyMetrics["freshness"]): ReactNode {
  if (freshness.length === 0) return <p className="muted">{t("metrics.noSamples")}</p>;
  const rows: BarRowData[] = freshness.map((row) => {
    const name = `${row.eventType} · ${row.source}`;
    const slow = row.within2sPct < 95;
    return {
      key: `${row.eventType} ${row.source}`,
      label: name,
      segments: [{ key: "within2s", value: row.within2sPct, series: "1" }],
      valueText: `${plain(row.within2sPct)} %`,
      note: `p95 ${formatInteger(row.p95Ms)} мс`,
      flag: slow ? t("metrics.slow") : undefined,
      tooltip: t("metrics.freshnessTooltip", {
        name,
        w2: plain(row.within2sPct),
        w5: plain(row.within5sPct),
        p95: row.p95Ms,
        n: row.count,
      }),
    };
  });
  return (
    <BarList
      rows={rows}
      max={100}
      track
      ariaLabel={t("metrics.chartLabel", {
        title: t("metrics.freshnessMeters"),
        summary: rows.map((row) => row.tooltip).join("; "),
      })}
    />
  );
}

/**
 * The weekly read as section cards (FB-74): a chart view per section with the plain table behind
 * "Таблиця". Every number is the core's (INV-1). `defaultView` is the view a card opens with.
 */
export function MetricsView({
  metrics,
  trend,
  defaultView = "chart",
}: {
  metrics: WeeklyMetrics;
  /** The 8-week trend (M13); the sparklines stay absent without it. */
  trend?: TrendMetrics | null;
  defaultView?: MetricsViewMode;
}) {
  const { freshness, waits, load, reconciles, answers, watchdog, attention, byDeviceKind } =
    metrics;
  return (
    <div className="settings-stack">
      <Section
        title={t("metrics.answers")}
        note="OKR-1"
        defaultView={defaultView}
        chart={answersChart(answers, trend)}
        table={
          <>
            <p className="small">
              {t("metrics.answersSummary", {
                hub: answers.hub,
                elsewhere: answers.elsewhere,
                share: answers.hubSharePct === null ? "—" : `${plain(answers.hubSharePct)} %`,
              })}
            </p>
            <table className="answers-table">
              <thead>
                <tr>
                  <th>{t("metrics.kind")}</th>
                  <th>{t("metrics.hub")}</th>
                  <th>{t("metrics.elsewhere")}</th>
                </tr>
              </thead>
              <tbody>
                {answers.byKind.map((row) => (
                  <tr key={row.kind}>
                    <td>{openLabel("metrics.answerKind", row.kind)}</td>
                    <td>{row.hub}</td>
                    <td>{row.elsewhere}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        }
      />

      <Section
        title={t("metrics.approvals")}
        note="OKR-2"
        defaultView={defaultView}
        chart={attentionChart(attention, trend)}
        table={
          <table className="attention-table">
            <tbody>
              <tr>
                <th scope="row">{t("metrics.answeredRequests")}</th>
                <td>{attention.count}</td>
              </tr>
              <tr>
                <th scope="row">{t("metrics.waitMedian")}</th>
                <td>{minutesSeconds(attention.medianMs)}</td>
              </tr>
              <tr>
                <th scope="row">{t("metrics.waitP90")}</th>
                <td>{minutesSeconds(attention.p90Ms)}</td>
              </tr>
              <tr>
                <th scope="row">{t("metrics.deskCount")}</th>
                <td>{attention.deskCount}</td>
              </tr>
              <tr>
                <th scope="row">{t("metrics.deskWaitMedian")}</th>
                <td>{minutesSeconds(attention.deskMedianMs)}</td>
              </tr>
              {attention.byKind.map((row) => (
                <tr key={row.kind}>
                  <th scope="row">
                    {t("metrics.kindRow", { kind: openLabel("notify.kind", row.kind) })}
                  </th>
                  <td>
                    {row.count}, {minutesSeconds(row.medianMs)}
                  </td>
                </tr>
              ))}
              <tr>
                <th scope="row">{t("metrics.resolvedHub")}</th>
                <td>{attention.byResolution.answered_in_hub}</td>
              </tr>
              <tr>
                <th scope="row">{t("metrics.resolvedElsewhere")}</th>
                <td>{attention.byResolution.answered_elsewhere}</td>
              </tr>
              <tr>
                <th scope="row">{t("metrics.goneBeforeAnswer")}</th>
                <td>{attention.byResolution.gone}</td>
              </tr>
            </tbody>
          </table>
        }
      />

      <Section
        title={t("metrics.byDevice")}
        defaultView={defaultView}
        chart={deviceChart(byDeviceKind, answers.byDay)}
        table={
          <>
            <table className="attention-table" data-testid="device-kind-table">
              <tbody>
                <tr>
                  <th scope="row">{t("metrics.answersDesk")}</th>
                  <td>{byDeviceKind.answers.desk}</td>
                </tr>
                <tr>
                  <th scope="row">{t("metrics.answersRemote")}</th>
                  <td>{byDeviceKind.answers.remote}</td>
                </tr>
                <tr>
                  <th scope="row">{t("metrics.answersPhone")}</th>
                  <td>{byDeviceKind.answers.phone}</td>
                </tr>
                <tr>
                  <th scope="row">{t("metrics.deskWaitMedian")}</th>
                  <td>{minutesSeconds(byDeviceKind.waitMedianMs.desk)}</td>
                </tr>
                <tr>
                  <th scope="row">{t("metrics.awayWaitMedian")}</th>
                  <td>{minutesSeconds(byDeviceKind.waitMedianMs.away)}</td>
                </tr>
              </tbody>
            </table>
            {answers.byDay && answers.byDay.length > 0 && (
              <table className="answers-by-day-table" data-testid="answers-by-day-table">
                <thead>
                  <tr>
                    <th>{t("metrics.day")}</th>
                    <th>{t("metrics.deviceDesk")}</th>
                    <th>{t("metrics.deviceRemote")}</th>
                    <th>{t("metrics.devicePhone")}</th>
                    <th>{t("metrics.hub")}</th>
                    <th>{t("metrics.elsewhere")}</th>
                  </tr>
                </thead>
                <tbody>
                  {answers.byDay.map((day) => (
                    <tr key={day.date}>
                      <td>{day.date}</td>
                      <td>{day.byDevice.desk}</td>
                      <td>{day.byDevice.remote}</td>
                      <td>{day.byDevice.phone}</td>
                      <td>{day.hub}</td>
                      <td>{day.elsewhere}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </>
        }
      />

      {metrics.turns && (
        <Section
          title={t("metrics.turns")}
          defaultView={defaultView}
          chart={turnsChart(metrics.turns)}
          table={
            <table className="turns-table">
              <thead>
                <tr>
                  <th>{t("metrics.day")}</th>
                  <th>{t("metrics.hub")}</th>
                  <th>{t("metrics.elsewhere")}</th>
                </tr>
              </thead>
              <tbody>
                <tr className="total">
                  <td>{t("metrics.total")}</td>
                  <td>{metrics.turns.byOrigin.hub}</td>
                  <td>{metrics.turns.byOrigin.elsewhere}</td>
                </tr>
                {metrics.turns.byDay.map((day) => (
                  <tr key={day.date}>
                    <td>{day.date}</td>
                    <td>{day.hub}</td>
                    <td>{day.elsewhere}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          }
        />
      )}

      <Section
        title={t("metrics.watchdog")}
        note="OKR-3"
        defaultView={defaultView}
        chart={watchdogChart(watchdog)}
        table={
          <dl className="watchdog-list small">
            <div>
              <dt>{t("metrics.episodes")}</dt>
              <dd>{watchdog.episodes}</dd>
            </div>
            <div>
              <dt>{t("metrics.flags")}</dt>
              <dd>{watchdog.flags}</dd>
            </div>
            <div>
              <dt>{t("metrics.flagLatencyMedian")}</dt>
              <dd>{minutesSeconds(watchdog.flagLatencyMedianMs)}</dd>
            </div>
            <div>
              <dt>{t("metrics.flagLatencyP90")}</dt>
              <dd>{minutesSeconds(watchdog.flagLatencyP90Ms)}</dd>
            </div>
            <div>
              <dt>{t("metrics.falseAlarms")}</dt>
              <dd>{watchdog.falseAlarms}</dd>
            </div>
            <div>
              <dt>{t("metrics.workingDays")}</dt>
              <dd>{watchdog.workingDays}</dd>
            </div>
            <div>
              <dt>{t("metrics.falseAlarmsPerDay")}</dt>
              <dd>{num(watchdog.falseAlarmsPerWorkingDay)}</dd>
            </div>
            <div>
              <dt>{t("metrics.asksAuto")}</dt>
              <dd>{watchdog.asks.auto}</dd>
            </div>
            <div>
              <dt>{t("metrics.asksManual")}</dt>
              <dd>{watchdog.asks.manual}</dd>
            </div>
          </dl>
        }
      />

      <Section
        title={t("metrics.waits")}
        defaultView={defaultView}
        chart={waitsChart(waits)}
        table={
          <table className="waits-table">
            <thead>
              <tr>
                <th>{t("metrics.waitingFor")}</th>
                <th>{t("metrics.count")}</th>
                <th>{t("metrics.median")}</th>
                <th>{t("metrics.p90")}</th>
                <th>{t("metrics.censored")}</th>
              </tr>
            </thead>
            <tbody>
              <tr className="total">
                <td>{t("metrics.all")}</td>
                <td>{waits.count}</td>
                <td>{num(waits.medianMs)}</td>
                <td>{num(waits.p90Ms)}</td>
                <td>{waits.censored}</td>
              </tr>
              {waits.byWaitingFor.map((row) => (
                <tr key={row.waitingFor}>
                  <td>{waitingForLabel(row.waitingFor)}</td>
                  <td>{row.count}</td>
                  <td>{num(row.medianMs)}</td>
                  <td>{num(row.p90Ms ?? null)}</td>
                  <td />
                </tr>
              ))}
            </tbody>
          </table>
        }
      />

      <Section
        title={t("metrics.load")}
        defaultView={defaultView}
        chart={loadChart(metrics)}
        table={
          <>
            <p className="small">
              {t("metrics.loadSummary", {
                self: plain(load.summary.cpuSelfPctMaxHour),
                total: plain(load.summary.cpuTotalPctMaxHour),
              })}
              <Bytes value={load.summary.rssMaxBytes} />.
            </p>
            {load.hourly.length === 0 ? (
              <p className="muted">{t("metrics.noLoad")}</p>
            ) : (
              <table className="load-table">
                <thead>
                  <tr>
                    <th>{t("metrics.hour")}</th>
                    <th>{t("metrics.coreCpu")}</th>
                    <th>{t("metrics.pollCpu")}</th>
                    <th>{t("metrics.rssAvg")}</th>
                    <th>{t("metrics.rssMax")}</th>
                    <th>{t("metrics.liveSessions")}</th>
                  </tr>
                </thead>
                <tbody>
                  {load.hourly.map((hour) => (
                    <tr key={hour.hourStart}>
                      <td>
                        <time dateTime={hour.hourStart}>{absoluteTime(hour.hourStart)}</time>
                      </td>
                      <td>{plain(hour.cpuSelfPct)}</td>
                      <td>{plain(hour.cpuPollPct)}</td>
                      <td>
                        <Bytes value={hour.rssAvgBytes} />
                      </td>
                      <td>
                        <Bytes value={hour.rssMaxBytes} />
                      </td>
                      <td>{plain(hour.liveSessionsAvg)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </>
        }
      />

      <Section
        title={t("metrics.freshness")}
        note="OKR-4"
        defaultView={defaultView}
        chart={freshnessChart(freshness)}
        table={
          freshness.length === 0 ? (
            <p className="muted">{t("metrics.noSamples")}</p>
          ) : (
            <table className="freshness-table">
              <thead>
                <tr>
                  <th>{t("metrics.event")}</th>
                  <th>{t("metrics.source")}</th>
                  <th>{t("metrics.count")}</th>
                  <th>{t("metrics.p50")}</th>
                  <th>{t("metrics.p95")}</th>
                  <th>{t("metrics.max")}</th>
                  <th>{t("metrics.within2")}</th>
                  <th>{t("metrics.within5")}</th>
                </tr>
              </thead>
              <tbody>
                {freshness.map((row) => (
                  <tr key={`${row.eventType} ${row.source}`}>
                    <td>{row.eventType}</td>
                    <td>{row.source}</td>
                    <td>{row.count}</td>
                    <td>{row.p50Ms}</td>
                    <td>{row.p95Ms}</td>
                    <td>{row.maxMs}</td>
                    <td>{plain(row.within2sPct)}</td>
                    <td>{plain(row.within5sPct)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        }
      />

      <details className="card metrics-details">
        <summary>{t("metrics.reconcilesCount", { n: reconciles.length })}</summary>
        <div className="card-body metrics">
          {reconciles.length === 0 ? (
            <p className="muted">{t("metrics.noReconciles")}</p>
          ) : (
            <table className="reconciles-table">
              <thead>
                <tr>
                  <th>{t("metrics.at")}</th>
                  <th>{t("metrics.trigger")}</th>
                  <th>{t("metrics.durationMs")}</th>
                </tr>
              </thead>
              <tbody>
                {reconciles.map((row) => (
                  <tr key={`${row.at} ${row.trigger}`}>
                    <td>
                      <time dateTime={row.at}>{absoluteTime(row.at)}</time>
                    </td>
                    <td>{row.trigger}</td>
                    <td>{row.durationMs}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </details>
    </div>
  );
}

/** The week stepper: previous and next ISO week, the range in words, "Цей тиждень", a jump field. */
export function WeekStepper({
  week,
  current,
  onChange,
}: {
  week: string;
  current: string;
  onChange: (week: string) => void;
}) {
  const [picking, setPicking] = useState(false);
  const atCurrent = week >= current;
  return (
    <div className="week-stepper">
      <button
        type="button"
        className="btn btn-icon"
        aria-label={t("metrics.prevWeek")}
        onClick={() => onChange(shiftWeek(week, -1))}
      >
        ‹
      </button>
      {picking ? (
        <input
          type="week"
          aria-label={t("metrics.weekLabel")}
          defaultValue={week}
          max={current}
          placeholder={t("metrics.weekPlaceholder")}
          onChange={(event) => {
            if (/^\d{4}-W\d{2}$/.test(event.target.value)) {
              onChange(event.target.value);
              setPicking(false);
            }
          }}
          onBlur={() => setPicking(false)}
        />
      ) : (
        <button
          type="button"
          className="btn week-range"
          aria-label={`${t("metrics.pickWeek")}: ${formatWeekRange(week)}`}
          onClick={() => setPicking(true)}
        >
          {formatWeekRange(week)} <span className="week-id">({week.slice(5)})</span>
        </button>
      )}
      <button
        type="button"
        className="btn btn-icon"
        aria-label={t("metrics.nextWeek")}
        disabled={atCurrent}
        onClick={() => onChange(shiftWeek(week, 1))}
      >
        ›
      </button>
      {!atCurrent && (
        <button type="button" className="btn-ghost" onClick={() => onChange(current)}>
          {t("metrics.thisWeek")}
        </button>
      )}
    </div>
  );
}

/** The `?week=` of the address bar ("" when absent). */
export function weekFromSearch(search: string): string {
  return new URLSearchParams(search).get("week") ?? "";
}

/**
 * `/metrics?week=…`: the weekly read; no `week` means the core's current week. FB-81: the phone
 * shell (`/m/metrics`) passes its own path and home.
 */
export function MetricsPage({
  path = "/metrics",
  home = "/",
  phone = false,
}: {
  /** This page's own path, for the week links. */
  path?: string;
  /** Where "back" goes. */
  home?: string;
  /** FB-81: the phone shell's header ("←" icon back beside the title), not the desktop button. */
  phone?: boolean;
} = {}) {
  const search = useSearch();
  const wanted = weekFromSearch(search);
  const [metrics, setMetrics] = useState<WeeklyMetrics | null>(null);
  const [trend, setTrend] = useState<TrendMetrics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);

  const load = useCallback(async (week: string) => {
    const call = ++latest.current;
    setLoading(true);
    setError(null);
    try {
      const read = await session.authed((token) =>
        fetchWeeklyMetrics(token, week.trim() === "" ? undefined : week.trim()),
      );
      if (call !== latest.current) return;
      setMetrics(read);
    } catch (failure) {
      if (call !== latest.current) return;
      setError(metricsFailureText(failure));
    } finally {
      if (call === latest.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(wanted);
  }, [load, wanted]);

  // The 8-week trend is optional: an older core or a failed read just leaves the sparklines out.
  useEffect(() => {
    let live = true;
    session
      .authed((token) => fetchMetricsTrend(token, 8))
      .then((read) => live && setTrend(read))
      .catch(() => live && setTrend(null));
    return () => {
      live = false;
    };
  }, []);

  const current = isoWeekOf(new Date());
  const shown = metrics?.week ?? (wanted || current);
  const go = (week: string) => navigate(`${path}?week=${encodeURIComponent(week)}`);

  return (
    <section className="settings-stack metrics-page">
      {phone ? (
        <header className="history-page-head">
          <a
            className="btn btn-icon"
            href={home}
            onClick={linkTo(home)}
            aria-label={t("metrics.back")}
            title={t("metrics.back")}
          >
            ←
          </a>
          <h1>{t("metrics.heading")}</h1>
        </header>
      ) : (
        <>
          <p className="settings-nav">
            <a className="btn btn-sm" href={home} onClick={linkTo(home)}>
              {t("metrics.back")}
            </a>
          </p>
          <h2>{t("metrics.heading")}</h2>
        </>
      )}
      <WeekStepper week={shown} current={current} onChange={go} />
      {error && (
        <div className="card">
          <div className="card-body">
            <p className="error" role="alert">
              {error}
            </p>
            <button type="button" className="btn" onClick={() => void load(wanted)}>
              {t("metrics.retry")}
            </button>
          </div>
        </div>
      )}
      {metrics === null && loading && (
        <div aria-busy="true">
          <div className="skeleton" />
        </div>
      )}
      {metrics && (
        <div className={loading ? "metrics-busy" : undefined} aria-busy={loading}>
          <MetricsView key={metrics.week} metrics={metrics} trend={trend} />
        </div>
      )}
    </section>
  );
}
