import { ConversationOutline, ConversationPage } from "@agent-hub/contract";
import { z } from "zod";
import { requestJson } from "./client.ts";
import { tolerantItems } from "./tolerant-items.ts";

/** The page schema, tolerant of item kinds a newer core adds. */
const TolerantPage = z.preprocess(
  tolerantItems,
  ConversationPage,
) as unknown as typeof ConversationPage;

export interface PageQuery {
  /** `olderCursor` of a previous page, passed back unchanged; null = the newest page. */
  before?: string | null;
  limit?: number;
}

function search(page: PageQuery): string {
  const query = new URLSearchParams();
  if (page.limit !== undefined) query.set("limit", String(page.limit));
  if (page.before) query.set("before", page.before);
  return query.size > 0 ? `?${query.toString()}` : "";
}

/** `GET /api/v1/sessions/{sessionId}/conversation`: one page, newest first. */
export function fetchConversation(
  token: string,
  sessionId: string,
  page: PageQuery = {},
): Promise<ConversationPage> {
  return requestJson(
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/conversation${search(page)}`,
    { token, schema: TolerantPage },
  );
}

/** `GET /api/v1/sessions/{sessionId}/subagents/{agentId}/conversation`: a subagent's trace. */
export function fetchSubagentConversation(
  token: string,
  sessionId: string,
  agentId: string,
  page: PageQuery = {},
): Promise<ConversationPage> {
  return requestJson(
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/subagents/${encodeURIComponent(agentId)}/conversation${search(page)}`,
    { token, schema: TolerantPage },
  );
}

/**
 * `GET /api/v1/sessions/{sessionId}/conversation/outline[?q=]`: the user's messages, or the
 * text matches of `q` (2–200 characters), over the whole transcript.
 */
export function fetchOutline(
  token: string,
  sessionId: string,
  q?: string,
): Promise<ConversationOutline> {
  const query = q === undefined ? "" : `?q=${encodeURIComponent(q)}`;
  return requestJson(
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/conversation/outline${query}`,
    { token, schema: ConversationOutline },
  );
}
