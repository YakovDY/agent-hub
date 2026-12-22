import type { Project, Session } from "@agent-hub/contract";
import { type CSSProperties, useState } from "react";
import { removeSession } from "../api/sessions.ts";
import { useRoster } from "../app-state.ts";
import { session as authSession } from "../auth/session.ts";
import { AccountAlertLine } from "../components/AccountAlert.tsx";
import { AsleepGroup } from "../components/AsleepGroup.tsx";
import { DropButton } from "../components/DropButton.tsx";
import { MachineLabel, MachineState } from "../components/MachineLabel.tsx";
import { RenameForm, renameFromUi } from "../components/RenameForm.tsx";
import {
  AlertDot,
  canRemove,
  orderSessions,
  relativeSince,
  removeFailureText,
  rowMenuItems,
  SessionChip,
  sessionLabel,
  useNow,
} from "../components/SessionRow.tsx";
import { UnseenDot } from "../components/UnseenDot.tsx";
import { t } from "../i18n/uk.ts";
import {
  effectiveProviders,
  historyProviders,
  launchProviders,
  providerOf,
  type WebProvider,
} from "../providers/capabilities.ts";
import {
  machineAway,
  type ProjectMachine,
  projectMachine,
  projectTitle,
  providersForProject,
} from "../providers/machines.ts";
import { useProviders } from "../providers/use-providers.ts";
import { linkTo } from "../router.ts";
import { groupedAsleep } from "../state/idle-settings.ts";
import { splitByProject } from "../state/inactive.ts";
import {
  PHONE_METRICS_PATH,
  phoneHistoryPath,
  phoneLaunchPath,
  phoneSessionPath,
} from "./routes.ts";

/**
 * FB-81: one row per project, like the sidebar's group head: colour bar, name, session count and
 * the "＋" launch split button whose menu holds Історія.
 */
export function PhoneProjects({
  projects,
  sessions,
  providers = effectiveProviders(null),
}: {
  projects: readonly Project[];
  sessions: readonly Session[];
  /** FB-49: what the roster's providers allow (launch, history); absent = the legacy provider. */
  providers?: readonly WebProvider[];
}) {
  if (projects.length === 0) return null;
  return (
    <section className="phone-projects" aria-label={t("projects.heading")}>
      <h3 className="phone-projects-heading">{t("projects.heading")}</h3>
      <ul className="phone-list">
        {projects.map((project) => (
          <PhoneProjectRow
            key={project.projectId}
            project={project}
            count={sessions.filter((s) => s.projectId === project.projectId).length}
            providers={providers}
          />
        ))}
      </ul>
    </section>
  );
}

function PhoneProjectRow({
  project,
  count,
  providers,
}: {
  project: Project;
  count: number;
  providers: readonly WebProvider[];
}) {
  const launch = phoneLaunchPath(project.projectId);
  const history = phoneHistoryPath(project.projectId);
  const machine = projectMachine(providers, project);
  const title = projectTitle(project, machine);
  const served = providersForProject(providers, project);
  const now = useNow(15_000);
  // FB-83: no dead control while the project's computer is away.
  const launchable = !machineAway(machine, now) && launchProviders(served).length > 0;
  const items =
    historyProviders(served).length > 0
      ? [{ label: t("home.history"), href: history, onClick: linkTo(history) }]
      : [];
  return (
    <li
      className="phone-project"
      data-project-id={project.projectId}
      style={{ "--project-color": project.color } as CSSProperties}
    >
      <span className="color-bar" aria-hidden="true" />
      <span
        className={machine ? "phone-project-name has-machine" : "phone-project-name"}
        title={t("home.groupTooltip", { name: project.name, path: project.rootPath })}
      >
        {project.name}
        <MachineLabel machine={machine} />
        <span className="group-count" title={t("roster.sessionCount", { n: count })}>
          {count}
        </span>
        <MachineState machine={machine} now={now} />
      </span>
      {(launchable || items.length > 0) && (
        <DropButton
          className="dropbutton-accent dropbutton-icon"
          {...(launchable
            ? {
                primary: {
                  label: "＋",
                  title: t("home.launch"),
                  href: launch,
                  onClick: linkTo(launch),
                  ariaLabel: t("launch.formLabel", { project: title }),
                },
              }
            : {})}
          items={items}
          menuLabel={t("home.moreActions", { project: title })}
        />
      )}
    </li>
  );
}

/** Every session, ordered like the sidebar; one row each with colour, status and waiting badge. */
export function PhoneSessionList({
  sessions,
  projects,
  now,
  providers = effectiveProviders(null),
}: {
  sessions: readonly Session[];
  projects: readonly Project[];
  now: number;
  providers?: readonly WebProvider[];
}) {
  const { active, inactive } = splitByProject(sessions, projects);
  const waiting = inactive.reduce((sum, s) => sum + s.attentionCount, 0);
  const inactiveProjects = projects.filter((p) => p.active === false);
  return (
    <>
      {sessions.length === 0 ? (
        <p className="muted">{t("phone.noSessions")}</p>
      ) : active.length === 0 ? (
        <p className="muted">{t("phone.noActiveSessions")}</p>
      ) : (
        <SessionItems sessions={active} projects={projects} now={now} providers={providers} />
      )}
      <PhoneProjects
        projects={projects.filter((p) => p.active !== false)}
        sessions={sessions}
        providers={providers}
      />
      {(inactive.length > 0 || inactiveProjects.length > 0) && (
        <details className="inactive-projects">
          <summary>{t("phone.inactiveWaiting", { n: waiting })}</summary>
          {inactive.length > 0 && (
            <SessionItems sessions={inactive} projects={projects} now={now} providers={providers} />
          )}
          <PhoneProjects projects={inactiveProjects} sessions={sessions} providers={providers} />
        </details>
      )}
    </>
  );
}

function SessionItems({
  sessions,
  projects,
  now,
  providers,
}: {
  sessions: readonly Session[];
  projects: readonly Project[];
  now: number;
  providers: readonly WebProvider[];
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
  const renderRow = (session: Session) => (
    <PhoneSessionRow
      key={session.sessionId}
      session={session}
      project={projects.find((p) => p.projectId === session.projectId)}
      now={now}
      provider={providerOf(providers, session)}
      machine={projectMachine(
        providers,
        projects.find((p) => p.projectId === session.projectId),
      )}
    />
  );
  return (
    <ul className="phone-list">
      {orderSessions(shown).map(renderRow)}
      {folded.map(({ project, asleep }) => (
        <AsleepGroup
          key={project.projectId}
          projectId={project.projectId}
          label={t("asleep.groupOf", {
            project: projectTitle(project, projectMachine(providers, project)),
            n: asleep.length,
          })}
        >
          <ul className="phone-list asleep-list">{orderSessions(asleep).map(renderRow)}</ul>
        </AsleepGroup>
      ))}
    </ul>
  );
}

/** `sessions.remove` with this device's token; the row leaves on the core's event. */
function removeFromPhone(target: Session): Promise<void> {
  return authSession.authed((token) => removeSession(token, target.sessionId));
}

/**
 * One phone row (FB-70 S6): the project crumb (unseen dot, colour mark, name), the title (16 px,
 * clamp 3, the full name in the tooltip) as the link, the chip line, and a "⋯" menu with
 * Продовжити в хабі, Перейменувати and Прибрати where the state allows them.
 */
function PhoneSessionRow({
  session,
  project,
  now,
  provider,
  machine,
}: {
  machine: ProjectMachine | null;
  session: Session;
  project: Project | undefined;
  now: number;
  provider: WebProvider;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  // The crumb names the project, so the title fallback is only the short id.
  const name = sessionLabel(session, project ? undefined : t("phone.projectFallback"));
  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await removeFromPhone(session);
    } catch (failure) {
      setError(removeFailureText(failure));
    } finally {
      setBusy(false);
    }
  }
  const items = rowMenuItems({
    session,
    name,
    renameable: true,
    removable: canRemove(session.state),
    busy,
    path: phoneSessionPath,
    onRename: () => setRenaming(true),
    onRemove: () => void remove(),
  });
  const href = phoneSessionPath(session.sessionId);
  return (
    <li
      className="phone-session"
      data-session-id={session.sessionId}
      data-state={session.state}
      style={{ "--project-color": project?.color } as CSSProperties}
    >
      <span className="color-bar" aria-hidden="true" />
      <div className="phone-row-main">
        <span className="phone-crumb">
          <UnseenDot session={session} />
          {/* One flex item, so "· ПК" follows the name as text does. */}
          <span>
            {project?.name ?? t("phone.projectFallback")}
            <MachineLabel machine={machine} />
          </span>
        </span>
        {renaming ? (
          <RenameForm
            initial={session.title ?? ""}
            hasHubTitle={Boolean(session.hubTitle)}
            provider={provider}
            onSave={(title) => renameFromUi(session, title)}
            onClose={() => setRenaming(false)}
          />
        ) : (
          <a className="phone-row-link" href={href} onClick={linkTo(href)} title={name}>
            {name}
          </a>
        )}
        <span className="phone-meta">
          <SessionChip session={session} href="/m/" />
          <time dateTime={session.activity.since}>
            {relativeSince(session.activity.since, now)}
          </time>
          {session.alert != null && <AlertDot alert={session.alert} provider={provider} />}
        </span>
        <AccountAlertLine alert={session.alert} provider={provider} />
        {error && (
          <span className="error small" role="alert">
            {error}
          </span>
        )}
      </div>
      {!renaming && items.length > 0 && (
        <DropButton
          className="row-menu"
          items={items}
          menuLabel={t("session.moreActions", { name })}
        />
      )}
    </li>
  );
}

/** The Sessions tab. */
export function PhoneSessions() {
  const { sessions, projects } = useRoster();
  const providers = useProviders();
  const now = useNow(15_000);
  return (
    <section>
      <div className="phone-tab-head">
        <h2>
          {t("phone.sessionsHeading", { n: splitByProject(sessions, projects).active.length })}
        </h2>
        <a className="phone-link" href={PHONE_METRICS_PATH} onClick={linkTo(PHONE_METRICS_PATH)}>
          {t("home.metrics")}
        </a>
      </div>
      <PhoneSessionList sessions={sessions} projects={projects} now={now} providers={providers} />
    </section>
  );
}
