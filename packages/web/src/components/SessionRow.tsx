import type { Origin, Session, SessionState, SubagentSummary } from "@agent-hub/contract";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { ApiError, NetworkError } from "../api/client.ts";
import { DWELL_MS, scrollBox, shouldScroll } from "../hover-link/scroll.ts";
import { useHoveredSession } from "../hover-link/store.ts";
import { formatElapsed } from "../i18n/format.ts";
import { openLabel, type PlainKey, t, waitingForLabel } from "../i18n/uk.ts";
import { can, LEGACY_PROVIDER, type WebProvider } from "../providers/capabilities.ts";
import { attentionPath, linkTo, sessionPath } from "../router.ts";
import { AccountAlertLine, accountAlertWords } from "./AccountAlert.tsx";
import { BackgroundTasks, backgroundWaitText } from "./BackgroundTasks.tsx";
import { DropButton, type DropItem } from "./DropButton.tsx";
import { RenameForm } from "./RenameForm.tsx";
import { SubagentTree } from "./SubagentTree.tsx";
import { canTakeOver, takeOverHref } from "./TakeOverControl.tsx";
import { UnseenDot } from "./UnseenDot.tsx";

/** The weaker error mark (AD-58): a mark on the row, not a request. */
export const TURN_ERROR_TEXT = t("session.turnError");

/**
 * The red dot of a session with an alert: the account alerts say their own words, any other
 * value (also one this client does not know) is the plain turn error.
 */
export function AlertDot({
  alert,
  provider = LEGACY_PROVIDER,
}: {
  alert: string;
  provider?: WebProvider;
}) {
  const label = accountAlertWords(alert, provider)?.title ?? TURN_ERROR_TEXT;
  return <span className="alert-dot" role="img" title={label} aria-label={label} />;
}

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

/** A state a newer core added sorts last. */
const stateRank = (state: SessionState): number => STATE_ORDER[state] ?? 5;

/** Orders the core's sessions for display; it decides nothing about them (INV-1). */
export function orderSessions(sessions: readonly Session[]): Session[] {
  return [...sessions].sort(
    (a, b) =>
      stateRank(a.state) - stateRank(b.state) ||
      Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt) ||
      (a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0),
  );
}

/**
 * `"<project name> · <first 8 of the id>"` for a session without a title, else the id prefix.
 * The id is the agent's own: a plugin's provider prefix (`<provider>:`) is left out.
 */
export function fallbackLabel(sessionId: string, projectName?: string): string {
  const short = sessionId.slice(sessionId.indexOf(":") + 1).slice(0, 8);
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
  // An origin a newer core added reads as unknown.
  const origin = Object.hasOwn(ORIGIN_GLYPH, session.origin) ? session.origin : "unknown";
  return { glyph: ORIGIN_GLYPH[origin], label: t(ORIGIN_LABEL[origin]) };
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
 * The row menu's items (FB-70), in order: Продовжити в хабі (take-over candidates), Перейменувати
 * (when the row can rename), then, fenced off, Прибрати (idle, asleep and ended rows).
 */
export function rowMenuItems({
  session,
  name,
  renameable,
  removable,
  busy,
  onRename,
  onRemove,
  path = sessionPath,
}: {
  session: Session;
  name: string;
  /** The conversation path of a session, for the take-over link (the phone has its own). */
  path?: (sessionId: string) => string;
  renameable: boolean;
  removable: boolean;
  busy: boolean;
  onRename: () => void;
  onRemove: () => void;
}): DropItem[] {
  const items: DropItem[] = [];
  if (canTakeOver(session)) {
    const href = takeOverHref(path(session.sessionId));
    items.push({
      label: t("takeOver.action"),
      href,
      onClick: linkTo(href),
      ariaLabel: t("takeOver.actionLabel", { name }),
    });
  }
  if (renameable) {
    items.push({
      label: t("rename.action"),
      ariaLabel: t("rename.actionLabel", { name }),
      onClick: onRename,
    });
  }
  if (removable) {
    items.push({
      label: t("session.remove"),
      disabled: busy,
      separatorBefore: items.length > 0,
      ariaLabel: t("session.removeLabel", { name }),
      title: t("session.removeTitle"),
      onClick: onRemove,
    });
  }
  return items;
}

/**
 * The state chip (FB-67 background wait, FB-70 merged attention): with open requests it is a
 * warn-filled link to the attention page (`href`, the desktop's by default), else a plain chip.
 */
export function SessionChip({
  session,
  href = attentionPath(),
}: {
  session: Session;
  href?: string;
}) {
  const backgroundWait = backgroundWaitText(session);
  const stateText = `${backgroundWait ?? openLabel("state", session.state)}${
    session.waitingFor ? ` · ${waitingForLabel(session.waitingFor)}` : ""
  }`;
  const chipState = backgroundWait !== null ? "background" : session.state;
  if (session.attentionCount === 0) {
    return <span className={`state-chip state-${chipState}`}>{stateText}</span>;
  }
  const attentionText = t("session.waitingForAnswer", { n: session.attentionCount });
  return (
    <a
      className={`state-chip state-${chipState} has-attention`}
      href={href}
      onClick={linkTo(href)}
      title={attentionText}
      aria-label={t("session.attentionChipLabel", { waiting: attentionText, state: stateText })}
    >
      {session.waitingFor === "question" || session.waitingFor === "input_needed" ? "?" : "!"}{" "}
      {stateText} · {session.attentionCount}
    </a>
  );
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
  provider = LEGACY_PROVIDER,
}: {
  /** The session's provider (FB-49): the subagent marks and tree need `subagents`; texts word the rename. */
  provider?: WebProvider;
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
  const subagentsShown = can(provider, "subagents");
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

  const name = sessionLabel(session, projectName);
  const folder = session.relativeCwd === "" ? null : session.relativeCwd;
  // FB-70: the tooltip is the full name, with the folder on a second line below the root.
  const tooltip = folder === null ? name : t("session.titleTooltip", { name, folder });
  const menuItems = rowMenuItems({
    session,
    name,
    renameable: onRename !== undefined,
    removable,
    busy,
    onRename: () => setRenaming(true),
    onRemove: () => void remove(),
  });
  return (
    <li
      ref={rowRef}
      className={`session${selected ? " selected" : ""}${hovered ? " hover-linked" : ""}`}
      data-session-id={session.sessionId}
      data-state={session.state}
      style={{ "--project-color": color } as CSSProperties}
    >
      <span className="color-bar" aria-hidden="true" />
      <span className="session-gutter">
        <UnseenDot session={session} />
      </span>
      {renaming && onRename ? (
        <span className="session-main">
          <RenameForm
            initial={session.title ?? ""}
            hasHubTitle={Boolean(session.hubTitle)}
            provider={provider}
            onSave={(title) => onRename(session, title)}
            onClose={() => setRenaming(false)}
          />
        </span>
      ) : (
        <span className="session-main">
          <a
            className="session-title"
            href={sessionPath(session.sessionId)}
            onClick={linkTo(sessionPath(session.sessionId))}
            aria-current={selected ? "page" : undefined}
            title={tooltip}
          >
            {name}
          </a>
        </span>
      )}
      {!renaming && menuItems.length > 0 && (
        <DropButton
          className="row-menu"
          items={menuItems}
          menuLabel={t("session.moreActions", { name })}
        />
      )}
      <span className="session-meta">
        <SessionChip session={session} />
        <span className="activity">
          {backgroundWait === null && (
            <>
              {kind}
              {activity.tool ? ` · ${activity.tool}` : ""} ·{" "}
            </>
          )}
          <time dateTime={activity.since}>{relativeSince(activity.since, now)}</time>
        </span>
        {session.alert != null && <AlertDot alert={session.alert} provider={provider} />}
        {subagentsShown && session.subagentCounts.flagged > 0 && (
          <span
            className="subagent-flag"
            role="img"
            title={t("session.subagentFlagged", { n: session.subagentCounts.flagged })}
            aria-label={t("session.subagentFlaggedLabel")}
          >
            ⚑
          </span>
        )}
        {subagentsShown && session.subagentCounts.silent > 0 && (
          <span
            className="subagent-quiet-dot"
            role="img"
            title={t("session.subagentQuiet", { n: session.subagentCounts.silent })}
            aria-label={t("session.subagentQuietLabel")}
          />
        )}
        <span className="origin" role="img" title={glyph.label} aria-label={glyph.label}>
          {glyph.glyph}
        </span>
      </span>
      <AccountAlertLine alert={session.alert} provider={provider} />
      {error && (
        <span className="error small session-error" role="alert">
          {error}
        </span>
      )}
      <BackgroundTasks tasks={session.backgroundTasks} now={now} />
      {subagentsShown && (
        <SubagentTree
          sessionId={session.sessionId}
          subagents={subagents}
          now={now}
          {...(onAskStatus ? { onAsk: onAskStatus } : {})}
          {...(onMarkFalseAlarm ? { onMarkFalseAlarm } : {})}
        />
      )}
    </li>
  );
}
