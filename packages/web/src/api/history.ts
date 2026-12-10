import { ProjectHistory } from "@agent-hub/contract";
import { requestJson } from "./client.ts";

/**
 * `GET /api/v1/projects/{projectId}/history`: one page of the project's not-live sessions,
 * newest first. `cursor` is the previous page's `nextCursor`, passed back unchanged.
 */
export function fetchHistory(
  token: string,
  projectId: string,
  page: { limit?: number; cursor?: string | null } = {},
): Promise<ProjectHistory> {
  const query = new URLSearchParams();
  if (page.limit !== undefined) query.set("limit", String(page.limit));
  if (page.cursor) query.set("cursor", page.cursor);
  const search = query.size > 0 ? `?${query.toString()}` : "";
  return requestJson(`/api/v1/projects/${encodeURIComponent(projectId)}/history${search}`, {
    token,
    schema: ProjectHistory,
  });
}
