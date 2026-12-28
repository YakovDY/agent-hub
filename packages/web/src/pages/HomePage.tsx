import type { Device, Project, Session, SubagentSummary } from "@agent-hub/contract";
import { type CSSProperties, useState } from "react";
import { setProjectActive } from "../api/projects.ts";
import { removeAsleepSessions, removeSession } from "../api/sessions.ts";
import { askSubagentStatus, markFalseAlarm } from "../api/subagents.ts";
import { useRoster } from "../app-state.ts";
import { session as authSession } from "../auth/session.ts";
import { AsleepGroup } from "../components/AsleepGroup.tsx";
import { ComputersMenu } from "../components/ComputersMenu.tsx";
import { DropButton, type DropItem } from "../components/DropButton.tsx";
import { MachineLabel, MachineState } from "../components/MachineLabel.tsx";
import { Glyph } from "../components/OsIcon.tsx";
import { renameFromUi } from "../components/RenameForm.tsx";
import { orderSessions, SessionRow, useNow } from "../components/SessionRow.tsx";
import { SettingsDot } from "../components/SettingsDot.tsx";
import { Toggle } from "../components/Toggle.tsx";
import { t } from "../i18n/uk.ts";
import {
  historyProviders,
  launchProviders,
  providerOf,
  type WebProvider,
} from "../providers/capabilities.ts";
import {
  countedAttention,
  machineAway,
  projectMachine,
  projectTitle,
  providersForProject,
} from "../providers/machines.ts";
import { useProviders } from "../providers/use-providers.ts";
import { attentionPath, launchPath, linkTo } from "../router.ts";
import { groupedAsleep } from "../state/idle-settings.ts";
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

/** What a menu action reports: it runs with the busy flag and its failure shows under the header. */
type Act = (run: () => Promise<unknown>, failure: (error: unknown) => string) => void;

/**
 * The project header's menu (FB-20): History, "Remove all asleep" only while the project has
 * asleep or ended sessions, and last, fenced off, the active switch.
 */
export function projectMenuItems(
  project: Project,
  own: readonly Session[],
  busy: boolean,
  act: Act,
  /** FB-49: a provider of the roster can list non-live sessions; without one there is no history entry. */
  history = true,
  /** FB-83: the project's name with its computer's. */
  title = project.name,
): DropItem[] {
  const items: DropItem[] = [];
  if (history) {
    items.push({
      label: t("home.history"),
      href: historyPath(project.projectId),
      onClick: linkTo(historyPath(project.projectId)),
    });
  }
  if (hasAsleep([...own])) {
    items.push({
      label: t("home.removeAsleep"),
      disabled: busy,
      onClick: () =>
        act(
          () =>
            removeAllAsleep(
              title,
              project.projectId,
              (message) => window.confirm(message),
              (id) => authSession.authed((token) => removeAsleepSessions(token, id)),
            ),
          () => t("home.removeAsleepFailed"),
        ),
    });
  }
  return items;
}

/** The project header's active switch (FB-29): the same call the menu item made before. */
export function setProjectActiveFromSidebar(project: Project, active: boolean, act: Act): void {
  act(
    () => authSession.authed((token) => setProjectActive(token, project.projectId, active)),
    projectFailureText,
  );
}

function ProjectGroup({
  project,
  sessions,
  subagents,
  now,
  selectedSessionId,
  providers,
}: {
  providers: readonly WebProvider[];
  project: Project;
  sessions: readonly Session[];
  subagents: readonly SubagentSummary[];
  now: number;
  selectedSessionId: string | null;
}) {
  const own = orderSessions(sessions.filter((s) => s.projectId === project.projectId));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** Runs a menu action with the busy flag; its failure shows under the header row. */
  const act: Act = (run, failure) => {
    setError(null);
    setBusy(true);
    run()
      .catch((cause) => setError(failure(cause)))
      .finally(() => setBusy(false));
  };

  // FB-83: a computer's project has only what that computer offers.
  const machine = projectMachine(providers, project);
  const title = projectTitle(project, machine);
  const served = providersForProject(providers, project);
  const history = historyProviders(served).length > 0;
  // No dead control while the project's computer is away.
  const launchable = !machineAway(machine, now) && launchProviders(served).length > 0;
  const items = projectMenuItems(project, own, busy, act, history, title);
  // FB-50: the asleep sessions fold into one row at the bottom, unless the project opted out.
  const { shown, asleep } = groupedAsleep(own, project.groupAsleep !== false, selectedSessionId);
  const row = (session: Session) => (
    <SessionRow
      key={session.sessionId}
      session={session}
      color={project.color}
      projectName={project.name}
      now={now}
      onRemove={removeFromSidebar}
      onRename={renameFromUi}
      onAskStatus={askFromSidebar}
      onMarkFalseAlarm={markFromSidebar}
      selected={session.sessionId === selectedSessionId}
      provider={providerOf(providers, session)}
      subagents={subagents.filter((a) => a.sessionId === session.sessionId)}
    />
  );

  return (
    <li className="group-block" data-project-id={project.projectId}>
      <div className="group" style={{ "--project-color": project.color } as CSSProperties}>
        <span className="color-bar" aria-hidden="true" />
        <span
          className={machine === null ? "group-name" : "group-name has-machine"}
          title={t("home.groupTooltip", { name: project.name, path: project.rootPath })}
        >
          {project.name}
          <MachineLabel machine={machine} />
          <span className="group-count" title={t("roster.sessionCount", { n: own.length })}>
            {own.length}
          </span>
        </span>
        <Toggle
          ariaLabel={t("home.projectActive", { project: title })}
          checked={project.active !== false}
          disabled={busy}
          onChange={(next) => setProjectActiveFromSidebar(project, next, act)}
        />
        {(launchable || items.length > 0) && (
          <DropButton
            className="dropbutton-accent dropbutton-icon"
            {...(launchable
              ? {
                  primary: {
                    label: "＋",
                    title: t("home.launch"),
                    href: launchPath(project.projectId),
                    onClick: linkTo(launchPath(project.projectId)),
                    ariaLabel: t("launch.formLabel", { project: title }),
                  },
                }
              : {})}
            items={items}
            menuLabel={t("home.moreActions", { project: title })}
          />
        )}
      </div>
      <MachineState machine={machine} now={now} />
      {error !== null && (
        <p className="group-error small error" role="alert">
          {error}
        </p>
      )}
      {own.length > 0 && (
        <ul className="sessions">
          {shown.map(row)}
          {asleep.length > 0 && (
            <AsleepGroup
              projectId={project.projectId}
              label={t("asleep.group", { n: asleep.length })}
            >
              <ul className="sessions asleep-list">{asleep.map(row)}</ul>
            </AsleepGroup>
          )}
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
  selectedSessionId = null,
}: {
  /** Kept for the callers; the sidebar no longer names the device (FB-70, it is in Settings). */
  device?: Device;
  /** The session whose conversation is open beside the sidebar. */
  selectedSessionId?: string | null;
}) {
  const { projects, sessions, phase, attention, subagents } = useRoster();
  const now = useNow(15_000);
  const providers = useProviders();
  const activeProjects = projects.filter((p) => p.active !== false);
  const inactiveProjects = projects.filter((p) => p.active === false);
  const waiting = splitByProject(countedAttention(attention, projects, providers), projects);
  const group = (project: Project) => (
    <ProjectGroup
      key={project.projectId}
      project={project}
      sessions={sessions}
      subagents={subagents}
      now={now}
      selectedSessionId={selectedSessionId}
      providers={providers}
    />
  );
  return (
    <section>
      <div className="home-top">
        <AttentionLink count={waiting.active.length} />
        <nav className="home-links">
          <ComputersMenu />
          <a
            href="/metrics"
            className="home-icon"
            aria-label={t("home.metrics")}
            title={t("home.metrics")}
            onClick={linkTo("/metrics")}
          >
            <Glyph name="metrics" className="home-glyph" />
          </a>
          <a
            href="/settings"
            className="home-icon"
            aria-label={t("home.settings")}
            title={t("home.settings")}
            onClick={linkTo("/settings")}
          >
            <Glyph name="settings" className="home-glyph" />
            <SettingsDot />
          </a>
        </nav>
      </div>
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
