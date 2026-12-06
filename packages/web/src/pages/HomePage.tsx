import type { Device, Project, Session, SubagentSummary } from "@agent-hub/contract";
import { type CSSProperties, useState } from "react";
import { setProjectActive } from "../api/projects.ts";
import { removeAsleepSessions, removeSession } from "../api/sessions.ts";
import { askSubagentStatus, markFalseAlarm } from "../api/subagents.ts";
import { useRoster } from "../app-state.ts";
import { session as authSession } from "../auth/session.ts";
import { HealthBanner } from "../components/HealthBanner.tsx";
import { orderSessions, SessionRow, useNow } from "../components/SessionRow.tsx";
import { t } from "../i18n/uk.ts";
import { attentionPath, launchPath, linkTo } from "../router.ts";
import { splitByProject } from "../state/inactive.ts";
import { projectFailureText } from "./ProjectsSettings.tsx";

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
        {t("attention.heading", { n: count })}
      </a>
    </p>
  );
}

/** `sessions.remove` with this device's token; the row leaves on the core's event. */
function removeFromSidebar(target: Session): Promise<void> {
  return authSession.authed((token) => removeSession(token, target.sessionId));
}

/** Whether a sidebar group holds a session "Remove all asleep" would hide. */
export function hasAsleep(sessions: Session[]): boolean {
  return sessions.some((s) => !s.live && (s.state === "asleep" || s.state === "ended"));
}

/**
 * "Remove all asleep" for one project: asks first, then sends `sessions.removeAsleep`.
 * Resolves false when the user cancelled (nothing sent). The rows leave on the core's events.
 */
export async function removeAllAsleep(
  projectName: string,
  projectId: string,
  confirm: (message: string) => boolean,
  send: (projectId: string) => Promise<unknown>,
): Promise<boolean> {
  const message = t("home.removeAsleepConfirm", { project: projectName });
  if (!confirm(message)) return false;
  await send(projectId);
  return true;
}

function RemoveAsleepButton({
  projectId,
  projectName,
}: {
  projectId: string;
  projectName: string;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const onClick = () => {
    setError(null);
    setBusy(true);
    removeAllAsleep(
      projectName,
      projectId,
      (message) => window.confirm(message),
      (id) => authSession.authed((token) => removeAsleepSessions(token, id)),
    )
      .catch(() => setError(t("home.removeAsleepFailed")))
      .finally(() => setBusy(false));
  };
  return (
    <>
      <button type="button" className="small" disabled={busy} onClick={onClick}>
        {t("home.removeAsleep")}
      </button>
      {error !== null && (
        <span className="small" role="alert">
          {error}
        </span>
      )}
    </>
  );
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

function ActiveSwitch({ project }: { project: Project }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const onClick = () => {
    setError(null);
    setBusy(true);
    authSession
      .authed((token) => setProjectActive(token, project.projectId, project.active === false))
      .catch((failure) => setError(projectFailureText(failure)))
      .finally(() => setBusy(false));
  };
  return (
    <>
      <button type="button" className="small" disabled={busy} onClick={onClick}>
        {project.active !== false ? t("home.setInactive") : t("home.setActive")}
      </button>
      {error !== null && (
        <span className="small" role="alert">
          {error}
        </span>
      )}
    </>
  );
}

function ProjectGroup({
  project,
  sessions,
  subagents,
  now,
  selectedSessionId,
}: {
  project: Project;
  sessions: readonly Session[];
  subagents: readonly SubagentSummary[];
  now: number;
  selectedSessionId: string | null;
}) {
  const own = orderSessions(sessions.filter((s) => s.projectId === project.projectId));
  return (
    <li className="group-block" data-project-id={project.projectId}>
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
          {t("home.history")}
        </a>
        <a
          className="small"
          href={launchPath(project.projectId)}
          onClick={linkTo(launchPath(project.projectId))}
        >
          {t("home.launch")}
        </a>
        {hasAsleep(own) && (
          <RemoveAsleepButton projectId={project.projectId} projectName={project.name} />
        )}
        <ActiveSwitch project={project} />
        <span className="count" title={t("roster.sessionCount", { n: own.length })}>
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
              projectName={project.name}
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
}

/**
 * The sidebar: one group per active project in the core's order, with its colour bar, name, a
 * history link and session count, and its sessions under it ordered by state, then most
 * recent activity. Inactive projects (FB-18) follow in a closed "Inactive projects" section
 * that says how many requests wait there.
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
  const activeProjects = projects.filter((p) => p.active !== false);
  const inactiveProjects = projects.filter((p) => p.active === false);
  const waiting = splitByProject(attention, projects);
  const group = (project: Project) => (
    <ProjectGroup
      key={project.projectId}
      project={project}
      sessions={sessions}
      subagents={subagents}
      now={now}
      selectedSessionId={selectedSessionId}
    />
  );
  return (
    <section>
      <HealthBanner health={health} sessions={sessions} coreStartedAt={coreStartedAt} now={now} />
      <AttentionLink count={waiting.active.length} />
      <p className="muted small">
        {t("home.signedInBefore")}
        <strong>{device.name}</strong> ·{" "}
        <a href="/settings" onClick={linkTo("/settings")}>
          {t("home.settings")}
        </a>{" "}
        ·{" "}
        <a href="/metrics" onClick={linkTo("/metrics")}>
          {t("home.metrics")}
        </a>
      </p>
      {phase === "loading" && projects.length === 0 && (
        <p className="muted">{t("common.loading")}</p>
      )}
      {phase !== "loading" && projects.length === 0 && (
        <p className="muted">
          {t("home.noProjects")}{" "}
          <a href="/settings" onClick={linkTo("/settings")}>
            {t("home.registerOne")}
          </a>
          .
        </p>
      )}
      <ul className="groups">{activeProjects.map(group)}</ul>
      {inactiveProjects.length > 0 && (
        <details className="inactive-projects">
          <summary>
            {t("home.inactiveSummary", {
              n: inactiveProjects.length,
              waiting: waiting.inactive.length,
            })}
          </summary>
          <ul className="groups">{inactiveProjects.map(group)}</ul>
        </details>
      )}
    </section>
  );
}
