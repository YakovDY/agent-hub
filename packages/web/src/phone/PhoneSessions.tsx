import type { Project, Session } from "@agent-hub/contract";
import type { CSSProperties } from "react";
import { useRoster } from "../app-state.ts";
import { orderSessions, relativeSince, sessionLabel, useNow } from "../components/SessionRow.tsx";
import { linkTo } from "../router.ts";
import { phoneSessionPath } from "./routes.ts";

/** Every session, ordered like the sidebar; one row each with colour, status and waiting badge. */
export function PhoneSessionList({
  sessions,
  projects,
  now,
}: {
  sessions: readonly Session[];
  projects: readonly Project[];
  now: number;
}) {
  if (sessions.length === 0) return <p className="muted">No sessions yet.</p>;
  return (
    <ul className="phone-list">
      {orderSessions(sessions).map((session) => {
        const project = projects.find((p) => p.projectId === session.projectId);
        return (
          <li
            key={session.sessionId}
            className="phone-session"
            data-session-id={session.sessionId}
            data-state={session.state}
            style={{ "--project-color": project?.color } as CSSProperties}
          >
            <a
              className="phone-row-link"
              href={phoneSessionPath(session.sessionId)}
              onClick={linkTo(phoneSessionPath(session.sessionId))}
            >
              <span className="color-bar" aria-hidden="true" />
              <span className="phone-row-main">
                <strong>{sessionLabel(session)}</strong>
                <span className="muted small">
                  {project?.name ?? "project"} ·{" "}
                  <span className={`state-chip state-${session.state}`}>
                    {session.state}
                    {session.waitingFor ? ` · ${session.waitingFor.replaceAll("_", " ")}` : ""}
                  </span>{" "}
                  ·{" "}
                  <time dateTime={session.activity.since}>
                    {relativeSince(session.activity.since, now)}
                  </time>
                </span>
              </span>
              {session.attentionCount > 0 && (
                <span
                  className="attention-mark"
                  role="img"
                  aria-label={`${session.attentionCount} waiting for your answer`}
                >
                  {session.waitingFor === "question" || session.waitingFor === "input_needed"
                    ? "?"
                    : "!"}{" "}
                  {session.attentionCount}
                </span>
              )}
            </a>
          </li>
        );
      })}
    </ul>
  );
}

/** The Sessions tab. */
export function PhoneSessions() {
  const { sessions, projects } = useRoster();
  const now = useNow(15_000);
  return (
    <section>
      <h2>Sessions ({sessions.length})</h2>
      <PhoneSessionList sessions={sessions} projects={projects} now={now} />
    </section>
  );
}
