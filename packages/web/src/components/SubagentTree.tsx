import type { SubagentShape, SubagentSummary } from "@agent-hub/contract";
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
 * `· 1 flagged` follows while any is flagged stuck.
 */
export function subagentCountText(count: number, flagged = 0): string {
  const text = `${count} ${count === 1 ? "subagent" : "subagents"}`;
  return flagged > 0 ? `${text} · ${flagged} flagged` : text;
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
  return `${kind}${activity.tool ? ` ${activity.tool}` : ""} ${sinceMinutes(activity.since, now)}`;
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
}: {
  sessionId: string;
  subagents: readonly SubagentSummary[];
  now: number;
}) {
  if (subagents.length === 0) return null;
  const flagged = subagents.filter((subagent) => subagent.state === "flagged_stuck").length;
  return (
    <details className="subagents" data-session-id={sessionId}>
      <summary>{subagentCountText(subagents.length, flagged)}</summary>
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
            </li>
          );
        })}
      </ul>
    </details>
  );
}
