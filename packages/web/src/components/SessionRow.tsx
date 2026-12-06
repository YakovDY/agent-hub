import {
  type Origin,
  type Session,
  SessionAlert,
  type SessionState,
  type SubagentSummary,
} from "@agent-hub/contract";
import { type CSSProperties, useEffect, useState } from "react";
import { ApiError, NetworkError } from "../api/client.ts";
import { attentionPath, linkTo, sessionPath } from "../router.ts";
import { SubagentTree } from "./SubagentTree.tsx";

const TURN_ERROR = SessionAlert.turnError;
/** The weaker error mark (AD-58): a mark on the row, not a request. */
export const TURN_ERROR_TEXT = "The last turn ended in an error";

/** States the core accepts `sessions.remove` in (the contract's `session_active` rule). */
const REMOVABLE: ReadonlySet<SessionState> = new Set(["idle", "asleep", "ended"]);

/** The row offers remove only for idle, asleep and ended sessions. */
export function canRemove(state: SessionState): boolean {
  return REMOVABLE.has(state);
}

const REMOVE_CODE_TEXT: Record<string, string> = {
  session_active: "It is working or waiting now; remove it when it is idle",
  session_not_found: "The hub no longer knows this session",
};

/** What a failed removal means to the user; the core's code is always shown. */
export function removeFailureText(error: unknown): string {
  if (error instanceof ApiError) {
    return `${REMOVE_CODE_TEXT[error.code] ?? "The core refused this"} (${error.code}).`;
  }
  if (error instanceof NetworkError) return "The core is not reachable.";
  return "Something went wrong.";
}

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

/** `"<project name> · <first 8 of the id>"` for a session without a title, else the id prefix. */
export function fallbackLabel(sessionId: string, projectName?: string): string {
  const short = sessionId.slice(0, 8);
  return projectName ? `${projectName} · ${short}` : short;
}

/** The title, else `"<project name> · <first 8 of the id>"` (FB-5), else the id prefix. */
export function titleLabel(
  title: string | null | undefined,
  sessionId: string,
  projectName?: string,
): string {
  return title ?? fallbackLabel(sessionId, projectName);
}

/** The session's title, else the fallback of `titleLabel`. */
export function sessionLabel(session: Session, projectName?: string): string {
  return titleLabel(session.title, session.sessionId, projectName);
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

/** The row's glyph: the hub glyph while a hub session host holds it, else the origin's. */
export function sessionGlyph(session: Pick<Session, "holder" | "origin">): {
  glyph: string;
  label: string;
} {
  if (session.holder === "host") return { glyph: ORIGIN_GLYPH.hub, label: "held by the hub" };
  return { glyph: ORIGIN_GLYPH[session.origin], label: ORIGIN_LABEL[session.origin] };
}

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
 * One session row: project colour bar, title (else short id) linking to its conversation, the
 * attention mark while requests wait (E03), a red dot when the last turn ended in an error
 * (E03 AD-58), state chip, activity kind with tool and a "since",
 * an origin glyph, a remove action on idle, asleep and ended rows, and the session's subagent
 * tree (E04) when the core tracks any.
 * Agent-supplied strings render as text only. The row leaves when the core's
 * `session.removed` arrives; a refusal shows inline with its code.
 */
export function SessionRow({
  session,
  color,
  projectName,
  now,
  onRemove,
  selected = false,
  subagents = [],
  onAskStatus,
  onMarkFalseAlarm,
}: {
  session: Session;
  color: string;
  /** For the title fallback `<project> · <short id>` (FB-5). */
  projectName?: string;
  now: number;
  onRemove?: (session: Session) => Promise<void>;
  /** The row's conversation is open beside the sidebar. */
  selected?: boolean;
  /** The session's tracked subagents (the roster's `subagents`, already filtered). */
  subagents?: readonly SubagentSummary[];
  /** "Ask for status" of a silent or flagged subagent (E04 AD-66). */
  onAskStatus?: (subagent: SubagentSummary) => Promise<void>;
  /** "Not stuck" of a flagged subagent and its undo (E04 AD-67). */
  onMarkFalseAlarm?: (subagent: SubagentSummary, falseAlarm: boolean) => Promise<void>;
}) {
  const { activity } = session;
  const kind = activity.kind.replace("_", " ");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const removable = onRemove !== undefined && canRemove(session.state);
  const glyph = sessionGlyph(session);

  async function remove() {
    if (!onRemove) return;
    setBusy(true);
    setError(null);
    try {
      await onRemove(session);
    } catch (failure) {
      setError(removeFailureText(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li
      className={selected ? "session selected" : "session"}
      data-session-id={session.sessionId}
      data-state={session.state}
      style={{ "--project-color": color } as CSSProperties}
    >
      <span className="color-bar" aria-hidden="true" />
      <span className="session-main">
        <a
          className="session-title"
          href={sessionPath(session.sessionId)}
          onClick={linkTo(sessionPath(session.sessionId))}
          aria-current={selected ? "page" : undefined}
          title={session.relativeCwd === "" ? session.sessionId : session.relativeCwd}
        >
          {sessionLabel(session, projectName)}
        </a>
        <span className="session-meta">
          {session.attentionCount > 0 && (
            <a
              className="attention-mark"
              href={attentionPath()}
              onClick={linkTo(attentionPath())}
              title={`${session.attentionCount} waiting for your answer`}
              aria-label={`${session.attentionCount} waiting for your answer`}
            >
              {session.waitingFor === "question" || session.waitingFor === "input_needed"
                ? "?"
                : "!"}{" "}
              {session.attentionCount}
            </a>
          )}{" "}
          {session.artifactCount > 0 && (
            <span
              className="artifact-count"
              title={`${session.artifactCount} shared ${session.artifactCount === 1 ? "file" : "files"}`}
            >
              {session.artifactCount} {session.artifactCount === 1 ? "file" : "files"}
            </span>
          )}{" "}
          {session.alert === TURN_ERROR && (
            <span
              className="alert-dot"
              role="img"
              title={TURN_ERROR_TEXT}
              aria-label={TURN_ERROR_TEXT}
            />
          )}{" "}
          {session.subagentCounts.flagged > 0 && (
            <span
              className="subagent-flag"
              role="img"
              title={`${session.subagentCounts.flagged} subagent(s) flagged stuck`}
              aria-label="subagent flagged stuck"
            >
              ⚑
            </span>
          )}{" "}
          {session.subagentCounts.silent > 0 && (
            <span
              className="subagent-quiet-dot"
              role="img"
              title={`${session.subagentCounts.silent} subagent(s) quiet`}
              aria-label="subagent quiet"
            />
          )}{" "}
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
        {error && (
          <span className="error small" role="alert">
            {error}
          </span>
        )}
      </span>
      {removable && (
        <button
          type="button"
          className="row-action"
          disabled={busy}
          onClick={() => void remove()}
          aria-label={`Remove ${sessionLabel(session, projectName)} from the sidebar`}
          title="Remove from the sidebar (until it is resumed)"
        >
          Remove
        </button>
      )}
      <span className="origin" role="img" title={glyph.label} aria-label={glyph.label}>
        {glyph.glyph}
      </span>
      <SubagentTree
        sessionId={session.sessionId}
        subagents={subagents}
        now={now}
        {...(onAskStatus ? { onAsk: onAskStatus } : {})}
        {...(onMarkFalseAlarm ? { onMarkFalseAlarm } : {})}
      />
    </li>
  );
}
