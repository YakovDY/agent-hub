import {
  CommandNames,
  FolderListing,
  type Project,
  ProjectLaunch,
  ProjectsRegisterAccepted,
  ProjectsRemoveAccepted,
  ProjectsSetActiveAccepted,
  ProjectsUpdateAccepted,
  type SlimeShape,
  Snapshot,
} from "@agent-hub/contract";
import { requestJson, sendCommand } from "./client.ts";

/** `GET /api/v1/snapshot`: the roster at `(epoch, seq)`. */
export function fetchSnapshot(token: string): Promise<Snapshot> {
  return requestJson("/api/v1/snapshot", { token, schema: Snapshot });
}

/** `GET /api/v1/projects/{projectId}/launch` (FB-49): the agents the project can be launched with. */
export function getProjectLaunch(token: string, projectId: string): Promise<ProjectLaunch> {
  return requestJson(`/api/v1/projects/${encodeURIComponent(projectId)}/launch`, {
    token,
    schema: ProjectLaunch,
  });
}

/**
 * `projects.register` with what the user typed. The core resolves and checks the path and
 * picks the colour when none is given; its rejection codes come back as `ApiError`.
 */
export async function registerProject(
  token: string,
  input: { path: string; name?: string; color?: string; shape?: SlimeShape },
): Promise<Project> {
  const { result } = await sendCommand(CommandNames.projectsRegister, input, {
    token,
    schema: ProjectsRegisterAccepted,
  });
  return result.project;
}

/** `projects.update`: rename, recolour, reshape (E05) and the FB-50 idle settings. */
export async function updateProject(
  token: string,
  input: {
    projectId: string;
    name?: string;
    color?: string;
    shape?: SlimeShape;
    ignoredFolders?: string[];
    sleepSweepMs?: number | null;
    groupAsleep?: boolean;
  },
): Promise<Project> {
  const { result } = await sendCommand(CommandNames.projectsUpdate, input, {
    token,
    schema: ProjectsUpdateAccepted,
  });
  return result.project;
}

/** `projects.setActive` (FB-18): the project moves to or from the inactive section. */
export async function setProjectActive(
  token: string,
  projectId: string,
  active: boolean,
): Promise<Project> {
  const { result } = await sendCommand(
    CommandNames.projectsSetActive,
    { projectId, active },
    { token, schema: ProjectsSetActiveAccepted },
  );
  return result.project;
}

/** `projects.remove`: the hub forgets the project; its directory is never touched. */
export async function removeProject(token: string, projectId: string): Promise<void> {
  await sendCommand(
    CommandNames.projectsRemove,
    { projectId },
    { token, schema: ProjectsRemoveAccepted },
  );
}

/**
 * `GET /api/v1/folders` (FB-97): the folders in one folder of the core's computer. No `path`: the
 * home folder; an empty one: the Windows drives.
 */
export function listFolders(
  token: string,
  path: string | undefined,
  hidden: boolean,
  signal?: AbortSignal,
): Promise<FolderListing> {
  const query = new URLSearchParams();
  if (path !== undefined) query.set("path", path);
  if (hidden) query.set("hidden", "1");
  const suffix = query.size > 0 ? `?${query.toString()}` : "";
  return requestJson(`/api/v1/folders${suffix}`, {
    token,
    schema: FolderListing,
    ...(signal ? { signal } : {}),
  });
}
