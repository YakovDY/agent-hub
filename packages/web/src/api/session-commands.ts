import { ProjectModels, SessionCommands } from "@agent-hub/contract";
import { requestJson } from "./client.ts";

/** FB-49: `?provider=<id>` picks the agent; absent (legacy core, one agent) leaves the URL as it was. */
function providerQuery(provider: string | undefined): string {
  return provider === undefined ? "" : `?provider=${encodeURIComponent(provider)}`;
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
): Promise<SessionCommands> {
  return requestJson(
    `/api/v1/projects/${encodeURIComponent(projectId)}/commands${providerQuery(provider)}`,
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
 * `GET /api/v1/projects/{projectId}/models` (FB-68): the models and effort levels Claude Code
 * offers at the project's root, the project's default marked; for the launch form's pickers.
 */
export function getProjectModels(
  token: string,
  projectId: string,
  signal?: AbortSignal,
  provider?: string,
): Promise<ProjectModels> {
  return requestJson(
    `/api/v1/projects/${encodeURIComponent(projectId)}/models${providerQuery(provider)}`,
    {
      token,
      schema: ProjectModels,
      timeoutMs: COMMANDS_TIMEOUT_MS,
      ...(signal ? { signal } : {}),
    },
  );
}
