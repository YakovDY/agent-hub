import type { AskReason, SubagentShape, SubagentSummary } from "@agent-hub/contract";
import { useEffect, useRef, useState } from "react";
import { ApiError, NetworkError } from "../api/client.ts";
import { linkTo, subagentPath } from "../router.ts";

const SHAPE_MARK: Record<SubagentShape, { mark: string; label: string }> = {
  foreground: { mark: "fg", label: "foreground: the parent waits for it" },
  background: { mark: "bg", label: "background: the parent went on" },
  unknown: { mark: "?", label: "shape not known yet" },
};

/** `12s`, `5m`, `3h`, `2d` since `since` (ISO time) at `now` (epoch ms). */
function since(time: string, now: number): string {
  const seconds = Math.max(0, Math.floor((now - Date.parse(time)) / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86_400)}d`;
}

/** Like `since`, but in minutes up to a day (`64m`): the marks show how long a call has been open. */
function sinceMinutes(time: string, now: number): string {
  const seconds = Math.max(0, Math.floor((now - Date.parse(time)) / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 86_400) return `${Math.floor(seconds / 60)}m`;
  return `${Math.floor(seconds / 86_400)}d`;
}

/**
 * `2 subagents` (or `1 subagent`): every tracked subagent of the session, finished included;
 * `· 1 flagged` follows while any is flagged stuck and `· 1 quiet` while any is silent, so the
 * status shows on the collapsed row of every session, selected or not (FB-9).
 */
export function subagentCountText(count: number, flagged = 0, quiet = 0): string {
  let text = `${count} ${count === 1 ? "subagent" : "subagents"}`;
  if (flagged > 0) text += ` · ${flagged} flagged`;
  if (quiet > 0) text += ` · ${quiet} quiet`;
  return text;
}

/** Why an ask cannot go, as the row says it (the core's `AskReason`). */
const ASK_REASON_TEXT: Record<AskReason, string> = {
  parent_in_subagent_call: "the parent waits for it (foreground)",
  parent_busy: "the parent is waiting for you or busy",
  already_asked: "already asked",
  session_not_live: "the session is not running",
  no_message_channel: "no channel to this session",
  daily_cap: "daily cap reached",
  auto_ask_off: "automatic ask is off",
  not_silent: "not silent",
  after_restart: "the core just restarted",
};

export function askReasonText(reason: string | null): string {
  return (reason !== null && ASK_REASON_TEXT[reason as AskReason]) || (reason ?? "unknown");
}

/** `HH:MM` in the browser's local time. */
function clockText(time: string): string {
  const date = new Date(time);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** What a failed ask means to the user; the core's code is always shown. */
export function askFailureText(error: unknown): string {
  if (error instanceof ApiError) {
    const reason = error.details?.reason;
    if (error.code === "ask_not_possible" && typeof reason === "string") {
      return `Not sent: ${askReasonText(reason)} (${reason}).`;
    }
    return `Not sent: the core refused this (${error.code}).`;
  }
  if (error instanceof NetworkError) return "Not sent: the core is not reachable.";
  return "Not sent: something went wrong.";
}

const ASKABLE: ReadonlySet<string> = new Set(["silent", "status_asked", "flagged_stuck"]);

/** `quiet` count: silent or asked and not yet flagged. */
function quietCount(subagents: readonly SubagentSummary[]): number {
  return subagents.filter((s) => s.state === "silent" || s.state === "status_asked").length;
}

export type SubagentMarkKind = "silent" | "flagged" | "long";

/**
 * The state mark of a running subagent (E04 AD-65), null when it has none: `quiet 7m` while
 * silent, `stuck? no output 9m` or `stuck? Bash open 41m, no CPU` when flagged, and
 * `long-running 64m` for a tool open for a long time (informational). Shown as the core decided.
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
        text: `stuck? ${subagent.inTool.name} open ${sinceMinutes(subagent.inTool.since, now)}, no CPU`,
      };
    }
    return { kind: "flagged", text: `stuck? no output ${silentFor ?? ""}`.trim() };
  }
  if (subagent.state === "silent" || subagent.state === "status_asked") {
    return { kind: "silent", text: `quiet ${silentFor ?? ""}`.trim() };
  }
  if (subagent.longRunning && subagent.inTool) {
    return { kind: "long", text: `long-running ${sinceMinutes(subagent.inTool.since, now)}` };
  }
  return null;
}

/** The activity of a running subagent: `running Bash 2m` (the AD-16 kind, the tool, since). */
export function subagentActivityText(subagent: SubagentSummary, now: number): string {
  const { activity } = subagent;
  const kind = activity.kind.replace("_", " ");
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
      setResult({ ok: true, text: "Asked: sent" });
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
          <span className="subagent-asked" title="The hub asked the session for status">
            asked <time dateTime={asked}>{clockText(asked)}</time>
          </span>
        </>
      )}
      {subagent.ask.possible && onAsk && (
        <>
          {" "}
          <button type="button" className="row-action" disabled={busy} onClick={() => void press()}>
            Ask for status
          </button>
        </>
      )}
      {!subagent.ask.possible && asked === null && (
        <>
          {" "}
          <span className="subagent-ask-reason small" data-reason={subagent.ask.reason ?? ""}>
            can't ask: {askReasonText(subagent.ask.reason)}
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
      return "Not marked: this episode was never flagged (episode_not_flagged).";
    }
    return `Not marked: the core refused this (${error.code}).`;
  }
  if (error instanceof NetworkError) return "Not marked: the core is not reachable.";
  return "Not marked: something went wrong.";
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
          Marked not stuck ·{" "}
          <button
            type="button"
            className="row-action"
            disabled={busy}
            onClick={() => void press(false)}
          >
            Undo
          </button>
        </span>
      ) : (
        <button
          type="button"
          className="row-action"
          disabled={busy}
          onClick={() => void press(true)}
        >
          Not stuck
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
              <span className="subagent-shape" title={shape.label}>
                {shape.mark}
              </span>{" "}
              <a className="subagent-type" href={path} onClick={linkTo(path)}>
                {subagent.agentType}
              </a>{" "}
              <span className="subagent-state">
                {finished && subagent.endedAt !== null ? (
                  <>
                    finished{" "}
                    <time dateTime={subagent.endedAt}>{since(subagent.endedAt, now)} ago</time>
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
