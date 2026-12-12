import type { Project, Session } from "@agent-hub/contract";
import type { CSSProperties } from "react";
import { useRoster } from "../app-state.ts";
import { AsleepGroup } from "../components/AsleepGroup.tsx";
import { backgroundWaitText } from "../components/BackgroundTasks.tsx";
import { orderSessions, relativeSince, sessionLabel, useNow } from "../components/SessionRow.tsx";
import { canTakeOver, takeOverHref } from "../components/TakeOverControl.tsx";
import { UnseenDot } from "../components/UnseenDot.tsx";
import { openLabel, t } from "../i18n/uk.ts";
import { linkTo } from "../router.ts";
import { groupedAsleep } from "../state/idle-settings.ts";
import { splitByProject } from "../state/inactive.ts";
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
  if (sessions.length === 0) return <p className="muted">{t("phone.noSessions")}</p>;
  const { active, inactive } = splitByProject(sessions, projects);
  const waiting = inactive.reduce((sum, s) => sum + s.attentionCount, 0);
  return (
    <>
      {active.length === 0 ? (
        <p className="muted">{t("phone.noActiveSessions")}</p>
      ) : (
        <SessionItems sessions={active} projects={projects} now={now} />
      )}
      {inactive.length > 0 && (
        <details className="inactive-projects">
          <summary>{t("phone.inactiveWaiting", { n: waiting })}</summary>
          <SessionItems sessions={inactive} projects={projects} now={now} />
        </details>
      )}
    </>
  );
}

function SessionItems({
  sessions,
  projects,
  now,
}: {
  sessions: readonly Session[];
  projects: readonly Project[];
  now: number;
}) {
  // FB-50: a project's asleep sessions fold into one "Сплячі · <project> (N)" row at the bottom,
  // expandable in place, unless the project opted out. Sessions of an unlisted project stay.
  const shown: Session[] = sessions.filter(
    (s) => !projects.some((p) => p.projectId === s.projectId),
  );
  const folded: Array<{ project: Project; asleep: Session[] }> = [];
  for (const project of projects) {
    const split = groupedAsleep(
      sessions.filter((s) => s.projectId === project.projectId),
      project.groupAsleep !== false,
    );
    shown.push(...split.shown);
    if (split.asleep.length > 0) folded.push({ project, asleep: split.asleep });
  }
  const renderRow = (session: Session) => {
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
            <strong>{sessionLabel(session, project?.name)}</strong>
            <span className="muted small">
              {session.title !== null || !project
                ? `${project?.name ?? t("phone.projectFallback")} · `
                : ""}
              <UnseenDot session={session} />
              <span
                className={`state-chip state-${backgroundWaitText(session) !== null ? "background" : session.state}`}
              >
                {backgroundWaitText(session) ?? openLabel("state", session.state)}
                {session.waitingFor
                  ? ` · ${openLabel("waitingFor", session.waitingFor).replaceAll("_", " ")}`
                  : ""}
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
              aria-label={t("session.waitingForAnswer", { n: session.attentionCount })}
            >
              {session.waitingFor === "question" || session.waitingFor === "input_needed"
                ? "?"
                : "!"}{" "}
              {session.attentionCount}
            </span>
          )}
        </a>
        {canTakeOver(session) && (
          <a
            className="phone-link take-over"
            href={takeOverHref(phoneSessionPath(session.sessionId))}
            onClick={linkTo(takeOverHref(phoneSessionPath(session.sessionId)))}
            aria-label={t("takeOver.actionLabel", {
              name: sessionLabel(session, project?.name),
            })}
          >
            {t("takeOver.action")}
          </a>
        )}
      </li>
    );
  };
  return (
    <ul className="phone-list">
      {orderSessions(shown).map(renderRow)}
      {folded.map(({ project, asleep }) => (
        <AsleepGroup
          key={project.projectId}
          projectId={project.projectId}
          label={t("asleep.groupOf", { project: project.name, n: asleep.length })}
        >
          <ul className="phone-list asleep-list">{orderSessions(asleep).map(renderRow)}</ul>
        </AsleepGroup>
      ))}
    </ul>
  );
}

/** The Sessions tab. */
export function PhoneSessions() {
  const { sessions, projects } = useRoster();
  const now = useNow(15_000);
  return (
    <section>
      <h2>{t("phone.sessionsHeading", { n: splitByProject(sessions, projects).active.length })}</h2>
      <PhoneSessionList sessions={sessions} projects={projects} now={now} />
    </section>
  );
}
