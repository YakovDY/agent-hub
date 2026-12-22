import { ProjectModels, SessionCommands } from "@agent-hub/contract";
import { requestJson } from "./client.ts";

/**
 * FB-83 R7: for a project of another computer, which of its agents' list: the one named, or
 * the one of this session.
 */
export interface ListingOf {
  agent?: string | undefined;
  sessionId?: string | undefined;
}

/** FB-49: `?provider=<id>` picks the agent; absent (legacy core, one agent) leaves the URL as it was. */
function providerQuery(provider: string | undefined, refresh = false, of: ListingOf = {}): string {
  const parts = [
    ...(provider === undefined ? [] : [`provider=${encodeURIComponent(provider)}`]),
    ...(of.agent === undefined ? [] : [`agent=${encodeURIComponent(of.agent)}`]),
    ...(of.sessionId === undefined ? [] : [`sessionId=${encodeURIComponent(of.sessionId)}`]),
    // FB-84: a user's retry lists again at once, past the core's failure back-off.
    ...(refresh ? ["refresh=1"] : []),
  ];
  return parts.length === 0 ? "" : `?${parts.join("&")}`;
}

/** FB-84: a core listing run is two attempts (5 s + 15 s) within the gateway's 25 s; the read gets a little more. */
export const COMMANDS_TIMEOUT_MS = 30_000;

/**
 * `GET /api/v1/projects/{projectId}/commands` (FB-45): the commands and skills at a project's
 * root, for the launch form where no session exists yet. Memory only, like the session list.
 */
export function getProjectCommands(
  token: string,
  projectId: string,
  signal?: AbortSignal,
  provider?: string,
  refresh = false,
  of?: ListingOf,
): Promise<SessionCommands> {
  return requestJson(
    `/api/v1/projects/${encodeURIComponent(projectId)}/commands${providerQuery(provider, refresh, of)}`,
    {
      token,
      schema: SessionCommands,
      timeoutMs: COMMANDS_TIMEOUT_MS,
      ...(signal ? { signal } : {}),
    },
  );
}

/**
 * `GET /api/v1/sessions/{sessionId}/commands` (FB-24): the slash commands and skills the
 * session offers. Private like conversation content: the caller keeps it in memory only.
 */
export function getSessionCommands(
  token: string,
  sessionId: string,
  signal?: AbortSignal,
): Promise<SessionCommands> {
  return requestJson(`/api/v1/sessions/${encodeURIComponent(sessionId)}/commands`, {
    token,
    schema: SessionCommands,
    timeoutMs: COMMANDS_TIMEOUT_MS,
    ...(signal ? { signal } : {}),
  });
}

/**
 * FB-101: the composer's list. A session the roster lacks (opened from the history) has no
 * session route (404), so a known project's list serves; otherwise the session's own.
 */
export function getComposerCommands(
  token: string,
  sessionId: string,
  inRoster: boolean,
  projectId: string | undefined,
  provider?: string,
): Promise<SessionCommands> {
  return !inRoster && projectId !== undefined
    ? // The core heeds the session only for a project of another computer.
      getProjectCommands(token, projectId, undefined, provider, false, { sessionId })
    : getSessionCommands(token, sessionId);
}

/**
 * `GET /api/v1/projects/{projectId}/models` (FB-68): the models and effort levels Claude Code
 * offers at the project's root, the project's default marked; for the launch form's pickers.
 */
export function getProjectModels(
  token: string,
  projectId: string,
  signal?: AbortSignal,
  provider?: string,
  refresh = false,
  of?: ListingOf,
): Promise<ProjectModels> {
  return requestJson(
    `/api/v1/projects/${encodeURIComponent(projectId)}/models${providerQuery(provider, refresh, of)}`,
    {
      token,
      schema: ProjectModels,
      timeoutMs: COMMANDS_TIMEOUT_MS,
      ...(signal ? { signal } : {}),
    },
  );
}
