import type { Device } from "@agent-hub/contract";
import type { CSSProperties } from "react";
import { useRoster } from "../app-state.ts";
import { HealthBanner } from "../components/HealthBanner.tsx";
import { orderSessions, SessionRow, useNow } from "../components/SessionRow.tsx";
import { linkTo } from "../router.ts";

/**
 * The sidebar: one group per project in the core's order, with its colour bar, name and
 * session count, and its sessions under it ordered by state, then most recent activity.
 */
export function HomePage({ device }: { device: Device }) {
  const { projects, sessions, health, coreStartedAt, phase } = useRoster();
  const now = useNow(15_000);
  return (
    <section>
      <HealthBanner health={health} sessions={sessions} coreStartedAt={coreStartedAt} now={now} />
      <p className="muted small">
        Signed in as <strong>{device.name}</strong> ·{" "}
        <a href="/settings" onClick={linkTo("/settings")}>
          Settings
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
