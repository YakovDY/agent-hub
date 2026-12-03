import type { Device, Session, SubagentSummary } from "@agent-hub/contract";
import type { CSSProperties } from "react";
import { removeSession } from "../api/sessions.ts";
import { askSubagentStatus, markFalseAlarm } from "../api/subagents.ts";
import { useRoster } from "../app-state.ts";
import { session as authSession } from "../auth/session.ts";
import { HealthBanner } from "../components/HealthBanner.tsx";
import { orderSessions, SessionRow, useNow } from "../components/SessionRow.tsx";
import { attentionPath, launchPath, linkTo } from "../router.ts";

/** `/projects/:projectId/history`. */
export function historyPath(projectId: string): string {
  return `/projects/${encodeURIComponent(projectId)}/history`;
}

/** The sidebar header's "Attention (n)": the open requests, opening the attention list. */
export function AttentionLink({ count }: { count: number }) {
  return (
    <p className="attention-link">
      <a
        href={attentionPath()}
        onClick={linkTo(attentionPath())}
        className={count > 0 ? "attention-open" : undefined}
      >
        Attention ({count})
      </a>
    </p>
  );
}

/** `sessions.remove` with this device's token; the row leaves on the core's event. */
function removeFromSidebar(target: Session): Promise<void> {
  return authSession.authed((token) => removeSession(token, target.sessionId));
}

/** `subagents.askStatus` with this device's token (the manual ask of a silent subagent). */
async function askFromSidebar(target: SubagentSummary): Promise<void> {
  await authSession.authed((token) => askSubagentStatus(token, target.sessionId, target.agentId));
}

/** `subagents.markFalseAlarm` with this device's token ("Not stuck" of a flagged episode). */
async function markFromSidebar(target: SubagentSummary, falseAlarm: boolean): Promise<void> {
  const episodeId = target.episode?.episodeId;
  if (!episodeId) return;
  await authSession.authed((token) =>
    markFalseAlarm(token, {
      sessionId: target.sessionId,
      agentId: target.agentId,
      episodeId,
      falseAlarm,
    }),
  );
}

/**
 * The sidebar: one group per project in the core's order, with its colour bar, name, a
 * history link and session count, and its sessions under it ordered by state, then most
 * recent activity.
 */
export function HomePage({
  device,
  selectedSessionId = null,
}: {
  device: Device;
  /** The session whose conversation is open beside the sidebar. */
  selectedSessionId?: string | null;
}) {
  const { projects, sessions, health, coreStartedAt, phase, attention, subagents } = useRoster();
  const now = useNow(15_000);
  return (
    <section>
      <HealthBanner health={health} sessions={sessions} coreStartedAt={coreStartedAt} now={now} />
      <AttentionLink count={attention.length} />
      <p className="muted small">
        Signed in as <strong>{device.name}</strong> ·{" "}
        <a href="/settings" onClick={linkTo("/settings")}>
          Settings
        </a>{" "}
        ·{" "}
        <a href="/metrics" onClick={linkTo("/metrics")}>
          Metrics
        </a>
      </p>
      {phase === "loading" && projects.length === 0 && <p className="muted">Loading…</p>}
      {phase !== "loading" && projects.length === 0 && (
        <p className="muted">
          No projects yet.{" "}
          <a href="/settings" onClick={linkTo("/settings")}>
            Register one in Settings
          </a>
          .
        </p>
      )}
      <ul className="groups">
        {projects.map((project) => {
          const own = orderSessions(sessions.filter((s) => s.projectId === project.projectId));
          return (
            <li key={project.projectId} className="group-block" data-project-id={project.projectId}>
              <div className="group" style={{ "--project-color": project.color } as CSSProperties}>
                <span className="color-bar" aria-hidden="true" />
                <span className="group-name" title={project.rootPath}>
                  {project.name}
                </span>
                <a
                  className="small"
                  href={historyPath(project.projectId)}
                  onClick={linkTo(historyPath(project.projectId))}
                >
                  History
                </a>
                <a
                  className="small"
                  href={launchPath(project.projectId)}
                  onClick={linkTo(launchPath(project.projectId))}
                >
                  Launch
                </a>
                <span className="count" title={`${own.length} sessions`}>
                  {own.length}
                </span>
              </div>
              {own.length > 0 && (
                <ul className="sessions">
                  {own.map((session) => (
                    <SessionRow
                      key={session.sessionId}
                      session={session}
                      color={project.color}
                      now={now}
                      onRemove={removeFromSidebar}
                      onAskStatus={askFromSidebar}
                      onMarkFalseAlarm={markFromSidebar}
                      selected={session.sessionId === selectedSessionId}
                      subagents={subagents.filter((a) => a.sessionId === session.sessionId)}
                    />
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
