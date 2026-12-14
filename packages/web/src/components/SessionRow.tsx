import {
  type Origin,
  type Session,
  SessionAlert,
  type SessionState,
  type SubagentSummary,
} from "@agent-hub/contract";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { ApiError, NetworkError } from "../api/client.ts";
import { DWELL_MS, scrollBox, shouldScroll } from "../hover-link/scroll.ts";
import { useHoveredSession } from "../hover-link/store.ts";
import { formatElapsed } from "../i18n/format.ts";
import { openLabel, type PlainKey, t } from "../i18n/uk.ts";
import { attentionPath, linkTo, sessionPath } from "../router.ts";
import { BackgroundTasks, backgroundWaitText } from "./BackgroundTasks.tsx";
import { DropButton } from "./DropButton.tsx";
import { RenameForm } from "./RenameForm.tsx";
import { SubagentTree } from "./SubagentTree.tsx";
import { canTakeOver, takeOverHref } from "./TakeOverControl.tsx";
import { UnseenDot } from "./UnseenDot.tsx";

const TURN_ERROR = SessionAlert.turnError;
/** The weaker error mark (AD-58): a mark on the row, not a request. */
export const TURN_ERROR_TEXT = t("session.turnError");

/** States the core accepts `sessions.remove` in (the contract's `session_active` rule). */
const REMOVABLE: ReadonlySet<SessionState> = new Set(["idle", "asleep", "ended"]);

/** The row offers remove only for idle, asleep and ended sessions. */
export function canRemove(state: SessionState): boolean {
  return REMOVABLE.has(state);
}

const REMOVE_CODE_TEXT: Record<string, PlainKey> = {
  session_active: "errors.remove.session_active",
  session_not_found: "errors.remove.session_not_found",
};

/** What a failed removal means to the user; the core's code is always shown. */
export function removeFailureText(error: unknown): string {
  if (error instanceof ApiError) {
    const key = Object.hasOwn(REMOVE_CODE_TEXT, error.code)
      ? REMOVE_CODE_TEXT[error.code]
      : undefined;
    return t("errors.withCode", { text: t(key ?? "errors.coreRefused"), code: error.code });
  }
  if (error instanceof NetworkError) return t("errors.networkDown");
  return t("errors.generic");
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

/** `12 с`, `5 хв`, `3 год`, `2 д` since `since` (ISO time) at `now` (epoch ms). */
export function relativeSince(since: string, now: number): string {
  return formatElapsed((now - Date.parse(since)) / 1000);
}

const ORIGIN_GLYPH: Record<Origin, string> = {
  plugin: "▣",
  cli: "›_",
  background: "◐",
  hub: "⌂",
  unknown: "?",
};

const ORIGIN_LABEL: Record<Origin, PlainKey> = {
  plugin: "session.origin.plugin",
  cli: "session.origin.cli",
  background: "session.origin.background",
  hub: "session.origin.hub",
  unknown: "session.origin.unknown",
};

/** The row's glyph: the hub glyph while a hub session host holds it, else the origin's. */
export function sessionGlyph(session: Pick<Session, "holder" | "origin">): {
  glyph: string;
  label: string;
} {
  if (session.holder === "host") return { glyph: ORIGIN_GLYPH.hub, label: t("session.heldByHub") };
  return { glyph: ORIGIN_GLYPH[session.origin], label: t(ORIGIN_LABEL[session.origin]) };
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
  onRename,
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
  /** FB-57: sets (or, with null, clears) the hub's title; without it the row has no rename action. */
  onRename?: (session: Session, title: string | null) => Promise<void>;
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
  // FB-67: a wait on background work replaces the `idle` chip (its text is the chip's), so a
  // narrow row that cuts the line never reads as plain idle.
  const backgroundWait = backgroundWaitText(session);
  const kind = openLabel("activity", activity.kind);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const removable = onRemove !== undefined && canRemove(session.state);
  const glyph = sessionGlyph(session);
  const hovered = useHoveredSession() === session.sessionId;
  const rowRef = useRef<HTMLLIElement>(null);

  // FB-33: a slime hovered on the meadow for the dwell time scrolls its row into view. The
  // meadow publishes nothing during a lift or carry, so this never fires then.
  useEffect(() => {
    const row = rowRef.current;
    if (!hovered || !row) return;
    const timer = setTimeout(() => {
      const box = row.getBoundingClientRect();
      if (!shouldScroll({ dwellMs: DWELL_MS, lifting: false, row: box, list: scrollBox(row) })) {
        return;
      }
      const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
      row.scrollIntoView?.({ block: "nearest", behavior: reduced ? "auto" : "smooth" });
    }, DWELL_MS);
    return () => clearTimeout(timer);
  }, [hovered]);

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
      ref={rowRef}
      className={`session${selected ? " selected" : ""}${hovered ? " hover-linked" : ""}`}
      data-session-id={session.sessionId}
      data-state={session.state}
      style={{ "--project-color": color } as CSSProperties}
    >
      <span className="color-bar" aria-hidden="true" />
      <span className="session-main">
        {renaming && onRename ? (
          <RenameForm
            initial={session.title ?? ""}
            hasHubTitle={Boolean(session.hubTitle)}
            onSave={(title) => onRename(session, title)}
            onClose={() => setRenaming(false)}
          />
        ) : (
          <span className="session-title-line">
            <a
              className="session-title"
              href={sessionPath(session.sessionId)}
              onClick={linkTo(sessionPath(session.sessionId))}
              aria-current={selected ? "page" : undefined}
              title={session.relativeCwd === "" ? session.sessionId : session.relativeCwd}
            >
              {sessionLabel(session, projectName)}
            </a>
            {onRename && (
              <button
                type="button"
                className="rename-trigger"
                aria-label={t("rename.actionLabel", { name: sessionLabel(session, projectName) })}
                title={t("rename.action")}
                onClick={() => setRenaming(true)}
              >
                {t("rename.action")}
              </button>
            )}
          </span>
        )}
        <span className="session-meta">
          {session.attentionCount > 0 && (
            <a
              className="attention-mark"
              href={attentionPath()}
              onClick={linkTo(attentionPath())}
              title={t("session.waitingForAnswer", { n: session.attentionCount })}
              aria-label={t("session.waitingForAnswer", { n: session.attentionCount })}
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
              title={t("session.filesShared", { n: session.artifactCount })}
            >
              {t("session.files", { n: session.artifactCount })}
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
              title={t("session.subagentFlagged", { n: session.subagentCounts.flagged })}
              aria-label={t("session.subagentFlaggedLabel")}
            >
              ⚑
            </span>
          )}{" "}
          {session.subagentCounts.silent > 0 && (
            <span
              className="subagent-quiet-dot"
              role="img"
              title={t("session.subagentQuiet", { n: session.subagentCounts.silent })}
              aria-label={t("session.subagentQuietLabel")}
            />
          )}{" "}
          <UnseenDot session={session} />
          <span
            className={`state-chip state-${backgroundWait !== null ? "background" : session.state}`}
          >
            {backgroundWait ?? openLabel("state", session.state)}
            {session.waitingFor
              ? ` · ${openLabel("waitingFor", session.waitingFor).replaceAll("_", " ")}`
              : ""}
          </span>{" "}
          <span className="activity">
            {backgroundWait === null && (
              <>
                {kind}
                {activity.tool ? ` · ${activity.tool}` : ""} ·{" "}
              </>
            )}
            <time dateTime={activity.since}>{relativeSince(activity.since, now)}</time>
          </span>
        </span>
        {error && (
          <span className="error small" role="alert">
            {error}
          </span>
        )}
      </span>
      {removable && canTakeOver(session) ? (
        // Two actions: the row's purpose first, the rest in the menu (FB-20).
        <DropButton
          className="row-action"
          primary={{
            label: t("takeOver.action"),
            href: takeOverHref(sessionPath(session.sessionId)),
            onClick: linkTo(takeOverHref(sessionPath(session.sessionId))),
            ariaLabel: t("takeOver.actionLabel", { name: sessionLabel(session, projectName) }),
          }}
          items={[
            ...(onRename
              ? [
                  {
                    label: t("rename.action"),
                    ariaLabel: t("rename.actionLabel", {
                      name: sessionLabel(session, projectName),
                    }),
                    onClick: () => setRenaming(true),
                  },
                ]
              : []),
            {
              label: t("session.remove"),
              disabled: busy,
              ariaLabel: t("session.removeLabel", { name: sessionLabel(session, projectName) }),
              title: t("session.removeTitle"),
              onClick: () => void remove(),
            },
          ]}
          menuLabel={t("session.moreActions", { name: sessionLabel(session, projectName) })}
        />
      ) : (
        <>
          {removable && (
            <button
              type="button"
              className="row-action"
              disabled={busy}
              onClick={() => void remove()}
              aria-label={t("session.removeLabel", { name: sessionLabel(session, projectName) })}
              title={t("session.removeTitle")}
            >
              {t("session.remove")}
            </button>
          )}
          {canTakeOver(session) && (
            <a
              className="row-action take-over"
              href={takeOverHref(sessionPath(session.sessionId))}
              onClick={linkTo(takeOverHref(sessionPath(session.sessionId)))}
              aria-label={t("takeOver.actionLabel", { name: sessionLabel(session, projectName) })}
            >
              {t("takeOver.action")}
            </a>
          )}
        </>
      )}
      <span className="origin" role="img" title={glyph.label} aria-label={glyph.label}>
        {glyph.glyph}
      </span>
      <BackgroundTasks tasks={session.backgroundTasks} now={now} />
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
