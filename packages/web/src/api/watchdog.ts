import { WatchdogLogPage } from "@agent-hub/contract";
import { requestJson } from "./client.ts";

/**
 * `GET /api/v1/sessions/{sessionId}/watchdog` (E04 AD-67): one page of the session's watchdog
 * log, newest first; `before` is the previous page's `nextBefore`.
 */
export function getWatchdogLog(
  token: string,
  sessionId: string,
  page: { limit?: number; before?: string | null } = {},
): Promise<WatchdogLogPage> {
  const query = new URLSearchParams();
  if (page.limit !== undefined) query.set("limit", String(page.limit));
  if (page.before) query.set("before", page.before);
  const search = query.size > 0 ? `?${query.toString()}` : "";
  return requestJson(`/api/v1/sessions/${encodeURIComponent(sessionId)}/watchdog${search}`, {
    token,
    schema: WatchdogLogPage,
  });
}
