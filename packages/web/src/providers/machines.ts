import type { AttentionSummary, Project, ProviderMachine } from "@agent-hub/contract";
import { formatShortDateTime, formatTime } from "../i18n/format.ts";
import { t } from "../i18n/uk.ts";
import { can, type WebProvider } from "./capabilities.ts";

/**
 * FB-83 (R7a): what the web knows of another computer's hub ("machine"). A project of one carries
 * its id in `Project.provider`; the provider with that id carries `machine` (the user's name for
 * the computer and the state of the link). With no machine connected every function here answers
 * "none", so nothing changes anywhere.
 */
export interface ProjectMachine {
  id: string;
  /** The user's name for the computer; empty when its provider is not in the roster. */
  label: string;
  status: ProviderMachine | null;
}

/** Losses shorter than this show nothing. */
export const MACHINE_GRACE_MS = 30_000;

export function machineById(providers: readonly WebProvider[], id: string): ProjectMachine {
  const status = providers.find((p) => p.id === id)?.machine ?? null;
  return { id, label: status?.label ?? "", status };
}

/** Whether a session's provider is another computer (also for the meadow's slice of the roster). */
export function runsOnMachine(
  providers: readonly { id: string; machine?: unknown }[] | null | undefined,
  session: { provider?: string | undefined },
): boolean {
  return providers?.some((p) => p.id === session.provider && p.machine !== undefined) ?? false;
}

/** The computer that owns the project, or null for this hub's own. */
export function projectMachine(
  providers: readonly WebProvider[],
  project: Pick<Project, "provider"> | null | undefined,
): ProjectMachine | null {
  const id = project?.provider;
  return id === undefined ? null : machineById(providers, id);
}

/** The computer a session runs on: its project's owner, else what its provider says. */
export function sessionMachine(
  providers: readonly WebProvider[],
  provider: WebProvider,
  project: Pick<Project, "provider"> | null | undefined,
): ProjectMachine | null {
  const owner = projectMachine(providers, project);
  if (owner !== null) return owner;
  return provider.machine === undefined ? null : machineById(providers, provider.id);
}

/**
 * The providers that serve a project: a computer's project has only that computer's, this hub's
 * own never has a computer's. Without computers it is the list as it is.
 */
export function providersForProject(
  providers: readonly WebProvider[],
  project: Pick<Project, "provider"> | null | undefined,
): readonly WebProvider[] {
  const id = project?.provider;
  if (id !== undefined) return providers.filter((p) => p.id === id);
  return providers.some((p) => p.machine !== undefined)
    ? providers.filter((p) => p.machine === undefined)
    : providers;
}

/** "Shop · ПК": the project's name where a label cannot be drawn (menus' names, questions). */
export function projectTitle(
  project: Pick<Project, "name">,
  machine: ProjectMachine | null,
): string {
  return machine?.label ? `${project.name} · ${machine.label}` : project.name;
}

/** `projectTitle` of a project by its id; null for one the roster does not hold. */
export function projectTitleById(
  projects: readonly Pick<Project, "projectId" | "name" | "provider">[],
  providers: readonly WebProvider[],
  projectId: string,
): string | null {
  const project = projects.find((p) => p.projectId === projectId);
  return project ? projectTitle(project, projectMachine(providers, project)) : null;
}

/**
 * FB-83 R7: the providers that may read the same account on another computer: for this hub's own
 * provider the computers, for a computer every other one. Only those that report usage.
 */
export function sameAccountCandidates(
  providers: readonly WebProvider[],
  provider: WebProvider | undefined,
): readonly string[] {
  if (provider === undefined) return [];
  return providers
    .filter(
      (other) =>
        other.id !== provider.id &&
        can(other, "usage") &&
        (provider.machine !== undefined || other.machine !== undefined),
    )
    .map((other) => other.id);
}

/** The computer's name in a sentence, also in the moment when its provider is already gone. */
export function machineName(machine: ProjectMachine): string {
  return machine.label || t("machines.unnamed");
}

/** "14:05", with the date when it is not today's. */
export function machineTime(at: string, now: number): string {
  const same = new Date(at).toDateString() === new Date(now).toDateString();
  return same ? formatTime(at) : formatShortDateTime(at);
}

/** The words of a link state; null while there is nothing to say (online, or a short loss). */
export function machineStateText(
  machine: ProjectMachine | ProviderMachine | null,
  now: number,
): string | null {
  if (machine === null) return null;
  const status = "status" in machine ? machine.status : machine;
  if (status === null) return null;
  switch (status.link) {
    case "online":
      return null;
    case "connecting":
      return now - Date.parse(status.since) < MACHINE_GRACE_MS
        ? null
        : t("machines.state.offline", { time: machineTime(status.since, now) });
    case "offline":
      return t("machines.state.offline", { time: machineTime(status.since, now) });
    case "outdated":
      return t("machines.state.outdated", { name: status.label });
    case "main_outdated":
      return t("machines.state.mainOutdated");
    case "unpaired":
      return t("machines.state.unpaired");
    default:
      return null;
  }
}

/** `steer.reason` or a launch `reasonCode` of a hub too old to be controlled from here. */
export function isOutdatedReason(reason: string | null | undefined): boolean {
  return reason === "machine_outdated";
}

/**
 * The reason for the state line of a computer's session. A session that only its history knows
 * has no `steer`; the plugin of a hub too old to be controlled declares no `continue`.
 */
export function machineSteerReason(
  provider: WebProvider,
  steer: { reason: string | null } | undefined,
): string | null {
  if (steer !== undefined) return steer.reason;
  return provider.machine?.link === "online" && !can(provider, "continue")
    ? "machine_outdated"
    : null;
}

/** Whether the computer is to be treated as away: no control of it is offered. */
export function machineAway(machine: ProjectMachine | null, now: number): boolean {
  return machineStateText(machine, now) !== null;
}

/** The state line of another computer's session or project; null while it takes commands. */
export function machineSessionText(
  machine: ProjectMachine,
  now: number,
  reason: string | null = null,
): string | null {
  const state =
    machineStateText(machine, now) ??
    (isOutdatedReason(reason)
      ? t("machines.state.outdated", { name: machineName(machine) })
      : null);
  return state === null ? null : `${state[0]?.toUpperCase()}${state.slice(1)}.`;
}

/** Links over which no answer travels. `connecting` is not one: a short loss shows nothing. */
const AWAY: ReadonlySet<string> = new Set(["offline", "unpaired", "outdated", "main_outdated"]);

/**
 * The computer that keeps a request from being answered now, or null: its link is away (also
 * before the core has said so of the request), or the core says so of the request itself. Such a request stays in the
 * lists with its reason and is left out of the counts and the badge.
 */
export function requestBlockedBy(
  providers: readonly WebProvider[],
  projects: readonly Project[],
  summary: Pick<AttentionSummary, "projectId" | "answerable" | "answerAtCode">,
): ProjectMachine | null {
  const machine = projectMachine(
    providers,
    projects.find((p) => p.projectId === summary.projectId),
  );
  if (machine === null) return null;
  const offline = !summary.answerable && summary.answerAtCode === "machine_offline";
  return offline || (machine.status !== null && AWAY.has(machine.status.link)) ? machine : null;
}

/** Why the request of an unreachable computer cannot be answered. */
export function blockedText(machine: ProjectMachine): string {
  const name = machineName(machine);
  switch (machine.status?.link) {
    case "unpaired":
      return t("machines.blocked.unpaired", { name });
    case "outdated":
      return t("machines.state.outdated", { name });
    case "main_outdated":
      return t("machines.state.mainOutdated");
    default:
      return t("machines.blocked.offline", { name });
  }
}

/** The requests that count: all but those an unreachable computer keeps from being answered. */
export function countedAttention<
  T extends Pick<AttentionSummary, "projectId" | "answerable" | "answerAtCode">,
>(items: readonly T[], projects: readonly Project[], providers: readonly WebProvider[]): T[] {
  return items.filter((item) => requestBlockedBy(providers, projects, item) === null);
}
