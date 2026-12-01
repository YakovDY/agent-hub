import type { Origin, Session, SessionState } from "@agent-hub/contract";
import { type CSSProperties, useEffect, useState } from "react";

/** Sidebar order (arch-epic Web client): by state, then most recent activity first. */
const STATE_ORDER: Record<SessionState, number> = {
  waiting: 0,
  working: 1,
  idle: 2,
  asleep: 3,
  ended: 4,
};

/** Orders the core's sessions for display; it decides nothing about them (INV-1). */
export function orderSessions(sessions: readonly Session[]): Session[] {
  return [...sessions].sort(
    (a, b) =>
      STATE_ORDER[a.state] - STATE_ORDER[b.state] ||
      Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt) ||
      (a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0),
  );
}

/** The title, else the first 8 characters of the session id. */
export function sessionLabel(session: Session): string {
  return session.title ?? session.sessionId.slice(0, 8);
}

/** `12s`, `5m`, `3h`, `2d` since `since` (ISO time) at `now` (epoch ms). */
export function relativeSince(since: string, now: number): string {
  const seconds = Math.max(0, Math.floor((now - Date.parse(since)) / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86_400)}d`;
}

const ORIGIN_GLYPH: Record<Origin, string> = {
  plugin: "▣",
  cli: "›_",
  background: "◐",
  hub: "⌂",
  unknown: "?",
};

const ORIGIN_LABEL: Record<Origin, string> = {
  plugin: "IDE plugin",
  cli: "terminal",
  background: "background",
  hub: "hub",
  unknown: "unknown origin",
};

/** Current time, re-read every `intervalMs` (the "since" column ticks every 15 s). */
export function useNow(intervalMs = 15_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

/**
 * One session row: project colour bar, title (else short id), state chip, activity kind with
 * tool and a "since", and an origin glyph. Agent-supplied strings render as text only.
 */
export function SessionRow({
  session,
  color,
  now,
}: {
  session: Session;
  color: string;
  now: number;
}) {
  const { activity } = session;
  const kind = activity.kind.replace("_", " ");
  return (
    <li
      className="session"
      data-session-id={session.sessionId}
      data-state={session.state}
      style={{ "--project-color": color } as CSSProperties}
    >
      <span className="color-bar" aria-hidden="true" />
      <span className="session-main">
        <span
          className="session-title"
          title={session.relativeCwd === "" ? session.sessionId : session.relativeCwd}
        >
          {sessionLabel(session)}
        </span>
        <span className="session-meta">
          <span className={`state-chip state-${session.state}`}>
            {session.state}
            {session.waitingFor ? ` · ${session.waitingFor.replaceAll("_", " ")}` : ""}
          </span>{" "}
          <span className="activity">
            {kind}
            {activity.tool ? ` · ${activity.tool}` : ""} ·{" "}
            <time dateTime={activity.since}>{relativeSince(activity.since, now)}</time>
          </span>
        </span>
      </span>
      <span
        className="origin"
        role="img"
        title={ORIGIN_LABEL[session.origin]}
        aria-label={ORIGIN_LABEL[session.origin]}
      >
        {ORIGIN_GLYPH[session.origin]}
      </span>
    </li>
  );
}
