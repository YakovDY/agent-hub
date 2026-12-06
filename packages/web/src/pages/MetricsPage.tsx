import type { WeeklyMetrics } from "@agent-hub/contract";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { ApiError, NetworkError } from "../api/client.ts";
import { fetchWeeklyMetrics } from "../api/metrics.ts";
import { session } from "../auth/session.ts";
import { linkTo } from "../router.ts";
import { absoluteTime } from "./HistoryPage.tsx";

/** What a failed weekly read means to the user; the core's code is always shown. */
export function metricsFailureText(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "bad_request") {
      return "That is not a week the core knows; use YYYY-Www, e.g. 2026-W49 (bad_request).";
    }
    return `The core refused this (${error.code}).`;
  }
  if (error instanceof NetworkError) return "The core is not reachable.";
  return "Something went wrong.";
}

/** A number as the core sent it; null (no data) as a dash. */
function num(value: number | null): string {
  return value === null ? "—" : String(value);
}

/** Milliseconds as `m:ss` (a flag latency); null as a dash. */
function minutesSeconds(ms: number | null): string {
  if (ms === null) return "—";
  const total = Math.round(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/** Bytes as MB for reading, with the core's exact value on hover. */
function Bytes({ value }: { value: number }) {
  return <span title={`${value} bytes`}>{(value / 1_000_000).toFixed(1)} MB</span>;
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
        Week {metrics.week}: {metrics.from.slice(0, 10)} to {metrics.to.slice(0, 10)} (UTC, end
        exclusive)
      </p>

      <h3>Answers</h3>
      <p className="small">
        In the hub: {answers.hub}; elsewhere: {answers.elsewhere}; hub share{" "}
        {answers.hubSharePct === null ? "—" : `${answers.hubSharePct} %`}.
      </p>
      <table className="answers-table">
        <thead>
          <tr>
            <th>Kind</th>
            <th>Hub</th>
            <th>Elsewhere</th>
          </tr>
        </thead>
        <tbody>
          {answers.byKind.map((row) => (
            <tr key={row.kind}>
              <td>{row.kind}</td>
              <td>{row.hub}</td>
              <td>{row.elsewhere}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h3>Approvals and questions</h3>
      <table className="attention-table">
        <tbody>
          <tr>
            <th scope="row">Answered requests</th>
            <td>{attention.count}</td>
          </tr>
          <tr>
            <th scope="row">Wait, median (m:ss)</th>
            <td>{minutesSeconds(attention.medianMs)}</td>
          </tr>
          <tr>
            <th scope="row">Wait, p90 (m:ss)</th>
            <td>{minutesSeconds(attention.p90Ms)}</td>
          </tr>
          <tr>
            <th scope="row">Answered with the desk connected</th>
            <td>{attention.deskCount}</td>
          </tr>
          <tr>
            <th scope="row">Desk wait, median (m:ss)</th>
            <td>{minutesSeconds(attention.deskMedianMs)}</td>
          </tr>
          {attention.byKind.map((row) => (
            <tr key={row.kind}>
              <th scope="row">Kind {row.kind}: answered, median (m:ss)</th>
              <td>
                {row.count}, {minutesSeconds(row.medianMs)}
              </td>
            </tr>
          ))}
          <tr>
            <th scope="row">Resolved in the hub</th>
            <td>{attention.byResolution.answered_in_hub}</td>
          </tr>
          <tr>
            <th scope="row">Resolved elsewhere</th>
            <td>{attention.byResolution.answered_elsewhere}</td>
          </tr>
          <tr>
            <th scope="row">Gone before an answer</th>
            <td>{attention.byResolution.gone}</td>
          </tr>
        </tbody>
      </table>

      <h3>By device</h3>
      <table className="attention-table" data-testid="device-kind-table">
        <tbody>
          <tr>
            <th scope="row">Answers at the desk</th>
            <td>{byDeviceKind.answers.desk}</td>
          </tr>
          <tr>
            <th scope="row">Answers from a remote desktop</th>
            <td>{byDeviceKind.answers.remote}</td>
          </tr>
          <tr>
            <th scope="row">Answers from a phone</th>
            <td>{byDeviceKind.answers.phone}</td>
          </tr>
          <tr>
            <th scope="row">Desk wait, median (m:ss)</th>
            <td>{minutesSeconds(byDeviceKind.waitMedianMs.desk)}</td>
          </tr>
          <tr>
            <th scope="row">Away wait, median (m:ss)</th>
            <td>{minutesSeconds(byDeviceKind.waitMedianMs.away)}</td>
          </tr>
        </tbody>
      </table>

      <h3>Subagent watchdog</h3>
      <dl className="watchdog-list small">
        <div>
          <dt>Silence episodes</dt>
          <dd>{watchdog.episodes}</dd>
        </div>
        <div>
          <dt>Flags</dt>
          <dd>{watchdog.flags}</dd>
        </div>
        <div>
          <dt>Flag latency, median (m:ss)</dt>
          <dd>{minutesSeconds(watchdog.flagLatencyMedianMs)}</dd>
        </div>
        <div>
          <dt>Flag latency, p90 (m:ss)</dt>
          <dd>{minutesSeconds(watchdog.flagLatencyP90Ms)}</dd>
        </div>
        <div>
          <dt>False alarms</dt>
          <dd>{watchdog.falseAlarms}</dd>
        </div>
        <div>
          <dt>Working days</dt>
          <dd>{watchdog.workingDays}</dd>
        </div>
        <div>
          <dt>False alarms per working day</dt>
          <dd>{num(watchdog.falseAlarmsPerWorkingDay)}</dd>
        </div>
        <div>
          <dt>Status asks, automatic</dt>
          <dd>{watchdog.asks.auto}</dd>
        </div>
        <div>
          <dt>Status asks, manual</dt>
          <dd>{watchdog.asks.manual}</dd>
        </div>
      </dl>

      <h3>Freshness</h3>
      {freshness.length === 0 ? (
        <p className="muted">No samples this week.</p>
      ) : (
        <table className="freshness-table">
          <thead>
            <tr>
              <th>Event</th>
              <th>Source</th>
              <th>Count</th>
              <th>p50 ms</th>
              <th>p95 ms</th>
              <th>Max ms</th>
              <th>≤2 s %</th>
              <th>≤5 s %</th>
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
                <td>{row.within2sPct}</td>
                <td>{row.within5sPct}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h3>Waits</h3>
      <table className="waits-table">
        <thead>
          <tr>
            <th>Waiting for</th>
            <th>Count</th>
            <th>Median ms</th>
            <th>p90 ms</th>
            <th>Censored</th>
          </tr>
        </thead>
        <tbody>
          <tr className="total">
            <td>all</td>
            <td>{waits.count}</td>
            <td>{num(waits.medianMs)}</td>
            <td>{num(waits.p90Ms)}</td>
            <td>{waits.censored}</td>
          </tr>
          {waits.byWaitingFor.map((row) => (
            <tr key={row.waitingFor}>
              <td>{row.waitingFor}</td>
              <td>{row.count}</td>
              <td>{num(row.medianMs)}</td>
              <td />
              <td />
            </tr>
          ))}
        </tbody>
      </table>

      <h3>Load</h3>
      <p className="small">
        Busiest hour: core CPU {load.summary.cpuSelfPctMaxHour} %, core and polls{" "}
        {load.summary.cpuTotalPctMaxHour} % of one core; RSS max{" "}
        <Bytes value={load.summary.rssMaxBytes} />.
      </p>
      {load.hourly.length === 0 ? (
        <p className="muted">No load samples this week.</p>
      ) : (
        <table className="load-table">
          <thead>
            <tr>
              <th>Hour</th>
              <th>Core CPU %</th>
              <th>Poll CPU %</th>
              <th>RSS avg</th>
              <th>RSS max</th>
              <th>Live sessions</th>
            </tr>
          </thead>
          <tbody>
            {load.hourly.map((hour) => (
              <tr key={hour.hourStart}>
                <td>
                  <time dateTime={hour.hourStart}>{absoluteTime(hour.hourStart)}</time>
                </td>
                <td>{hour.cpuSelfPct}</td>
                <td>{hour.cpuPollPct}</td>
                <td>
                  <Bytes value={hour.rssAvgBytes} />
                </td>
                <td>
                  <Bytes value={hour.rssMaxBytes} />
                </td>
                <td>{hour.liveSessionsAvg}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h3>Reconciles</h3>
      {reconciles.length === 0 ? (
        <p className="muted">No reconciles this week.</p>
      ) : (
        <table className="reconciles-table">
          <thead>
            <tr>
              <th>At</th>
              <th>Trigger</th>
              <th>Duration ms</th>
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
    <section>
      <p className="muted small">
        <a href="/" onClick={linkTo("/")}>
          ← Sessions
        </a>
      </p>
      <h2>Metrics</h2>
      <form className="week-form" onSubmit={onSubmit}>
        <label>
          Week{" "}
          <input
            type="text"
            value={week}
            placeholder="YYYY-Www"
            onChange={(event) => setWeek(event.target.value)}
            aria-label="ISO week"
          />
        </label>{" "}
        <button type="submit" disabled={loading}>
          {loading ? "Loading…" : "Show"}
        </button>
      </form>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {metrics && <MetricsView metrics={metrics} />}
    </section>
  );
}
