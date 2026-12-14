import type { WeeklyMetrics } from "@agent-hub/contract";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { ApiError, NetworkError } from "../api/client.ts";
import { fetchWeeklyMetrics } from "../api/metrics.ts";
import { session } from "../auth/session.ts";
import { SettingsCard } from "../components/SettingsCard.tsx";
import { formatInteger, formatMegabytes, formatNumber } from "../i18n/format.ts";
import { openLabel, t } from "../i18n/uk.ts";
import { linkTo } from "../router.ts";
import { absoluteTime } from "./HistoryPage.tsx";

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

/**
 * The weekly read as plain tables: answers (OKR-1), approvals and questions (OKR-2), freshness, waits (overall and per `waitingFor`), hourly
 * load with its summary, and reconciles. Every number is the core's (INV-1).
 */
export function MetricsView({ metrics }: { metrics: WeeklyMetrics }) {
  const { freshness, waits, load, reconciles, answers, watchdog, attention, byDeviceKind } =
    metrics;
  return (
    <div className="metrics">
      <p className="muted small">
        {t("metrics.weekRange", {
          week: metrics.week,
          from: metrics.from.slice(0, 10),
          to: metrics.to.slice(0, 10),
        })}
      </p>

      <h3>{t("metrics.answers")}</h3>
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

      <h3>{t("metrics.approvals")}</h3>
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

      <h3>{t("metrics.byDevice")}</h3>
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

      <h3>{t("metrics.watchdog")}</h3>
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

      <h3>{t("metrics.freshness")}</h3>
      {freshness.length === 0 ? (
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
      )}

      <h3>{t("metrics.waits")}</h3>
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
              <td>{openLabel("waitingFor", row.waitingFor)}</td>
              <td>{row.count}</td>
              <td>{num(row.medianMs)}</td>
              <td />
              <td />
            </tr>
          ))}
        </tbody>
      </table>

      <h3>{t("metrics.load")}</h3>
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

      <h3>{t("metrics.reconciles")}</h3>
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
  );
}

/** `/metrics`: the weekly read; the week field starts empty (the core's current week). */
export function MetricsPage() {
  const [week, setWeek] = useState("");
  const [metrics, setMetrics] = useState<WeeklyMetrics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);

  const load = useCallback(async (wanted: string) => {
    const call = ++latest.current;
    setLoading(true);
    setError(null);
    try {
      const read = await session.authed((token) =>
        fetchWeeklyMetrics(token, wanted.trim() === "" ? undefined : wanted.trim()),
      );
      if (call !== latest.current) return;
      setMetrics(read);
      setWeek(read.week);
    } catch (failure) {
      if (call !== latest.current) return;
      setError(metricsFailureText(failure));
    } finally {
      if (call === latest.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load("");
  }, [load]);

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    void load(week);
  };

  return (
    <section className="settings-stack">
      <p className="settings-nav">
        <a className="btn btn-sm" href="/" onClick={linkTo("/")}>
          {t("metrics.back")}
        </a>
      </p>
      <SettingsCard title={t("metrics.heading")}>
        <form className="week-form" onSubmit={onSubmit}>
          <label>
            {t("metrics.week")}{" "}
            <input
              type="text"
              value={week}
              placeholder={t("metrics.weekPlaceholder")}
              onChange={(event) => setWeek(event.target.value)}
              aria-label={t("metrics.weekLabel")}
            />
          </label>{" "}
          <button type="submit" disabled={loading}>
            {loading ? t("common.loading") : t("metrics.show")}
          </button>
        </form>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {metrics && <MetricsView metrics={metrics} />}
      </SettingsCard>
    </section>
  );
}
