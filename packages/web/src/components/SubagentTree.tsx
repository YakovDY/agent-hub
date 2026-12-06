import type { AskReason, SubagentShape, SubagentSummary } from "@agent-hub/contract";
import { useEffect, useRef, useState } from "react";
import { ApiError, NetworkError } from "../api/client.ts";
import { formatElapsed, formatElapsedMinutes, formatTime } from "../i18n/format.ts";
import { openLabel, type PlainKey, t } from "../i18n/uk.ts";
import { linkTo, subagentPath } from "../router.ts";

const SHAPE_MARK: Record<SubagentShape, { mark: PlainKey; label: PlainKey }> = {
  foreground: { mark: "subagents.shape.foreground.mark", label: "subagents.shape.foreground" },
  background: { mark: "subagents.shape.background.mark", label: "subagents.shape.background" },
  unknown: { mark: "subagents.shape.unknown.mark", label: "subagents.shape.unknown" },
};

/** Seconds, minutes, hours or days since `time` (ISO) at `now` (epoch ms). */
function since(time: string, now: number): string {
  return formatElapsed((now - Date.parse(time)) / 1000);
}

/** Like `since`, but in minutes up to a day: the marks show how long a call has been open. */
function sinceMinutes(time: string, now: number): string {
  return formatElapsedMinutes((now - Date.parse(time)) / 1000);
}

/**
 * the subagent count: every tracked subagent of the session, finished included;
 * a flagged count follows while any is flagged stuck and a quiet count while any is silent, so the
 * status shows on the collapsed row of every session, selected or not (FB-9).
 */
export function subagentCountText(count: number, flagged = 0, quiet = 0): string {
  let text = t("subagents.count", { n: count });
  if (flagged > 0) text += t("subagents.countFlagged", { n: flagged });
  if (quiet > 0) text += t("subagents.countQuiet", { n: quiet });
  return text;
}

/** Why an ask cannot go, as the row says it (the core's `AskReason`). */
const ASK_REASON_TEXT = {
  parent_in_subagent_call: "subagents.askReason.parent_in_subagent_call",
  parent_busy: "subagents.askReason.parent_busy",
  already_asked: "subagents.askReason.already_asked",
  session_not_live: "subagents.askReason.session_not_live",
  no_message_channel: "subagents.askReason.no_message_channel",
  daily_cap: "subagents.askReason.daily_cap",
  auto_ask_off: "subagents.askReason.auto_ask_off",
  not_silent: "subagents.askReason.not_silent",
  after_restart: "subagents.askReason.after_restart",
} as const satisfies Record<AskReason, PlainKey>;

export function askReasonText(reason: string | null): string {
  if (reason === null) return t("subagents.askReason.unknown");
  return Object.hasOwn(ASK_REASON_TEXT, reason) ? t(ASK_REASON_TEXT[reason as AskReason]) : reason;
}

/** What a failed ask means to the user; the core's code is always shown. */
export function askFailureText(error: unknown): string {
  if (error instanceof ApiError) {
    const reason = error.details?.reason;
    if (error.code === "ask_not_possible" && typeof reason === "string") {
      return t("errors.ask.notPossible", { reason: askReasonText(reason), code: reason });
    }
    return t("errors.ask.refused", { code: error.code });
  }
  if (error instanceof NetworkError) return t("errors.ask.network");
  return t("errors.ask.generic");
}

const ASKABLE: ReadonlySet<string> = new Set(["silent", "status_asked", "flagged_stuck"]);

/** `quiet` count: silent or asked and not yet flagged. */
function quietCount(subagents: readonly SubagentSummary[]): number {
  return subagents.filter((s) => s.state === "silent" || s.state === "status_asked").length;
}

export type SubagentMarkKind = "silent" | "flagged" | "long";

/**
 * The state mark of a running subagent (E04 AD-65), null when it has none: "quiet 7 min" while
 * silent, "stuck? no output 9 min" or "stuck? Bash open 41 min, no CPU" when flagged, and
 * "long-running 64 min" for a tool open for a long time (informational). Shown as the core decided.
 */
export function subagentMark(
  subagent: SubagentSummary,
  now: number,
): { kind: SubagentMarkKind; text: string } | null {
  if (subagent.state === "finished") return null;
  const silentFor = subagent.silentSince ? sinceMinutes(subagent.silentSince, now) : null;
  if (subagent.state === "flagged_stuck") {
    if (subagent.episode?.flagReason === "tool_no_cpu" && subagent.inTool) {
      return {
        kind: "flagged",
        text: t("subagents.mark.stuckTool", {
          tool: subagent.inTool.name,
          for: sinceMinutes(subagent.inTool.since, now),
        }),
      };
    }
    return { kind: "flagged", text: t("subagents.mark.stuckSilent", { for: silentFor ?? "" }) };
  }
  if (subagent.state === "silent" || subagent.state === "status_asked") {
    return { kind: "silent", text: t("subagents.mark.quiet", { for: silentFor ?? "" }) };
  }
  if (subagent.longRunning && subagent.inTool) {
    return {
      kind: "long",
      text: t("subagents.mark.long", { for: sinceMinutes(subagent.inTool.since, now) }),
    };
  }
  return null;
}

/** The activity of a running subagent: "running Bash 2 min" (the AD-16 kind, the tool, since). */
export function subagentActivityText(subagent: SubagentSummary, now: number): string {
  const { activity } = subagent;
  const kind = openLabel("activity", activity.kind);
  return `${kind}${activity.tool ? ` ${activity.tool}` : ""} ${since(activity.since, now)}`;
}

/**
 * The ask part of a row (E04 AD-66) for a silent or flagged subagent: "asked HH:MM" once an ask
 * went in the episode, the "Ask for status" button while the core says it can go, else why not.
 * The result of a press shows inline. The core decides; this shows it (INV-1).
 */
function AskControl({
  subagent,
  onAsk,
}: {
  subagent: SubagentSummary;
  onAsk?: (subagent: SubagentSummary) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  if (!ASKABLE.has(subagent.state)) return null;
  const episode = subagent.episode;
  const asked = episode !== null && episode.outcome === null ? episode.askedAt : null;

  async function press() {
    if (!onAsk) return;
    setBusy(true);
    setResult(null);
    try {
      await onAsk(subagent);
      setResult({ ok: true, text: t("subagents.askSent") });
    } catch (failure) {
      setResult({ ok: false, text: askFailureText(failure) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {asked !== null && (
        <>
          {" "}
          <span className="subagent-asked" title={t("subagents.askedTitle")}>
            {t("subagents.asked")} <time dateTime={asked}>{formatTime(asked)}</time>
          </span>
        </>
      )}
      {subagent.ask.possible && onAsk && (
        <>
          {" "}
          <button type="button" className="row-action" disabled={busy} onClick={() => void press()}>
            {t("subagents.askButton")}
          </button>
        </>
      )}
      {!subagent.ask.possible && asked === null && (
        <>
          {" "}
          <span className="subagent-ask-reason small" data-reason={subagent.ask.reason ?? ""}>
            {t("subagents.cannotAsk", { reason: askReasonText(subagent.ask.reason) })}
          </span>
        </>
      )}
      {result && (
        <>
          {" "}
          <span
            className={result.ok ? "subagent-ask-result small" : "error small"}
            role={result.ok ? "status" : "alert"}
          >
            {result.text}
          </span>
        </>
      )}
    </>
  );
}

/** What a failed mark means to the user; the core's code is always shown. */
export function markFailureText(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "episode_not_flagged") {
      return t("errors.mark.notFlagged");
    }
    return t("errors.mark.refused", { code: error.code });
  }
  if (error instanceof NetworkError) return t("errors.mark.network");
  return t("errors.mark.generic");
}

/**
 * The false-alarm part of a row (E04 AD-67) for a subagent whose episode was flagged: the
 * "Not stuck" button, or "Marked not stuck · Undo" once the core says it is marked. A refusal
 * shows inline. The mark itself is the core's `episode.falseAlarm` (INV-1).
 */
function NotStuckControl({
  subagent,
  onMark,
}: {
  subagent: SubagentSummary;
  onMark?: (subagent: SubagentSummary, falseAlarm: boolean) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const episode = subagent.episode;
  if (!onMark || episode === null || episode.flaggedAt === null) return null;

  async function press(falseAlarm: boolean) {
    if (!onMark) return;
    setBusy(true);
    setError(null);
    try {
      await onMark(subagent, falseAlarm);
    } catch (failure) {
      setError(markFailureText(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {" "}
      {episode.falseAlarm ? (
        <span className="subagent-not-stuck small">
          {t("subagents.markedNotStuck")}{" "}
          <button
            type="button"
            className="row-action"
            disabled={busy}
            onClick={() => void press(false)}
          >
            {t("subagents.undo")}
          </button>
        </span>
      ) : (
        <button
          type="button"
          className="row-action"
          disabled={busy}
          onClick={() => void press(true)}
        >
          {t("subagents.notStuck")}
        </button>
      )}
      {error && (
        <>
          {" "}
          <span className="error small" role="alert">
            {error}
          </span>
        </>
      )}
    </>
  );
}

/**
 * The subagent tree under a session row (E04, AD-69): a chevron with the count, and one row per
 * subagent the core tracks: agent type (text only), `fg`/`bg`/`?`, its activity while it runs, or
 * a greyed "finished" with its end time. Each row opens the E02 subagent trace. It shows what
 * the core sends and decides nothing (INV-1).
 */
export function SubagentTree({
  sessionId,
  subagents,
  now,
  onAsk,
  onMarkFalseAlarm,
}: {
  sessionId: string;
  subagents: readonly SubagentSummary[];
  now: number;
  /** "Ask for status" (`subagents.askStatus`); without it the row shows no button. */
  onAsk?: (subagent: SubagentSummary) => Promise<void>;
  /** "Not stuck" and its undo (`subagents.markFalseAlarm`); without it the row shows no button. */
  onMarkFalseAlarm?: (subagent: SubagentSummary, falseAlarm: boolean) => Promise<void>;
}) {
  const flagged = subagents.filter((subagent) => subagent.state === "flagged_stuck").length;
  const attention = flagged > 0 || quietCount(subagents) > 0;
  // `open` is fixed at the first render so React never closes a tree the user opened; a quiet or
  // flagged subagent that appears later opens it through the element, and nothing closes it.
  const [initiallyOpen] = useState(attention);
  const detailsRef = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (attention && detailsRef.current) detailsRef.current.open = true;
  }, [attention]);
  if (subagents.length === 0) return null;
  return (
    <details
      className="subagents"
      data-session-id={sessionId}
      ref={detailsRef}
      // A flagged or quiet subagent is visible without opening the row (FB-9).
      {...(initiallyOpen ? { open: true } : {})}
    >
      <summary>{subagentCountText(subagents.length, flagged, quietCount(subagents))}</summary>
      <ul className="subagent-list">
        {subagents.map((subagent) => {
          const finished = subagent.state === "finished";
          const shape = SHAPE_MARK[subagent.shape];
          const path = subagentPath(subagent.sessionId, subagent.agentId);
          const mark = subagentMark(subagent, now);
          return (
            <li
              key={subagent.agentId}
              className={finished ? "subagent finished" : "subagent"}
              data-agent-id={subagent.agentId}
              data-state={subagent.state}
            >
              <span className="subagent-shape" title={t(shape.label)}>
                {t(shape.mark)}
              </span>{" "}
              <a className="subagent-type" href={path} onClick={linkTo(path)}>
                {subagent.agentType}
              </a>{" "}
              <span className="subagent-state">
                {finished && subagent.endedAt !== null ? (
                  <>
                    {t("subagents.finished")}{" "}
                    <time dateTime={subagent.endedAt}>
                      {t("subagents.finishedAgo", { since: since(subagent.endedAt, now) })}
                    </time>
                  </>
                ) : (
                  subagentActivityText(subagent, now)
                )}
              </span>
              {mark && (
                <>
                  {" "}
                  <span className={`subagent-mark ${mark.kind}`} data-mark={mark.kind}>
                    {mark.text}
                  </span>
                </>
              )}
              <AskControl
                key={subagent.episode?.episodeId ?? "none"}
                subagent={subagent}
                {...(onAsk ? { onAsk } : {})}
              />
              <NotStuckControl
                key={`mark-${subagent.episode?.episodeId ?? "none"}`}
                subagent={subagent}
                {...(onMarkFalseAlarm ? { onMark: onMarkFalseAlarm } : {})}
              />
            </li>
          );
        })}
      </ul>
    </details>
  );
}
