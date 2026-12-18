import { SessionContextDetail } from "@agent-hub/contract";
import { requestJson } from "./client.ts";

/** The core asks the provider within 5 s; the read gets a little more. */
export const CONTEXT_TIMEOUT_MS = 8_000;

/**
 * `GET /api/v1/sessions/{sessionId}/context` (FB-49 P11): the category breakdown of the session's
 * context window. 404 `not_found` (nothing now), 422 `unsupported` and failures are the caller's
 * "breakdown unavailable".
 */
export function getSessionContext(
  token: string,
  sessionId: string,
  signal?: AbortSignal,
): Promise<SessionContextDetail> {
  return requestJson(`/api/v1/sessions/${encodeURIComponent(sessionId)}/context`, {
    token,
    schema: SessionContextDetail,
    timeoutMs: CONTEXT_TIMEOUT_MS,
    ...(signal ? { signal } : {}),
  });
}
