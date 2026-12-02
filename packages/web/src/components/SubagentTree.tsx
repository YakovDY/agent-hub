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

/** `2 subagents` (or `1 subagent`): every tracked subagent of the session, finished included. */
export function subagentCountText(count: number): string {
  return `${count} ${count === 1 ? "subagent" : "subagents"}`;
}

/** The activity of a running subagent: `running Bash 2m` (the AD-16 kind, the tool, since). */
export function subagentActivityText(subagent: SubagentSummary, now: number): string {
  const { activity } = subagent;
  const kind = activity.kind.replace("_", " ");
  return `${kind}${activity.tool ? ` ${activity.tool}` : ""} ${since(activity.since, now)}`;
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
  return (
    <details className="subagents" data-session-id={sessionId}>
      <summary>{subagentCountText(subagents.length)}</summary>
      <ul className="subagent-list">
        {subagents.map((subagent) => {
          const finished = subagent.state === "finished";
          const shape = SHAPE_MARK[subagent.shape];
          const path = subagentPath(subagent.sessionId, subagent.agentId);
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
            </li>
          );
        })}
      </ul>
    </details>
  );
}
