import { SessionCommands } from "@agent-hub/contract";
import { requestJson } from "./client.ts";

/** The core's listing run is cut at 5 s; the read gets a little more. */
export const COMMANDS_TIMEOUT_MS = 8_000;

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
