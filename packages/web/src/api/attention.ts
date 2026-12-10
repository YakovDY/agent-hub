import {
  Attention,
  AttentionAnswerAccepted,
  type AttentionSummary,
  CommandNames,
} from "@agent-hub/contract";
import { requestJson, sendCommand } from "./client.ts";

/** `GET /api/v1/attention/{attentionId}`: the summary, and the detail while open. */
export function fetchAttention(token: string, attentionId: string): Promise<Attention> {
  return requestJson(`/api/v1/attention/${encodeURIComponent(attentionId)}`, {
    token,
    schema: Attention,
  });
}

export interface AttentionAnswerRequest {
  attentionId: string;
  behavior: "allow" | "deny";
  /** Deny only: sent to the agent, never stored by the core. */
  message?: string;
  /** Allow only: one of the detail's session-scope suggestions. */
  suggestionId?: string;
  /** Allow on a question: one answer per question text (AD-55). */
  answers?: Record<string, string>;
  /** Reuse an id to resend the same answer after a drop; the core acts once. */
  commandId?: string;
}

/**
 * `attention.answer`: accepted once the agent's host took the answer; a request someone else
 * answered first is refused with `already_resolved`.
 */
export async function answerAttention(
  token: string,
  request: AttentionAnswerRequest,
): Promise<AttentionSummary> {
  const { commandId, ...body } = request;
  const { result } = await sendCommand(
    CommandNames.attentionAnswer,
    { ...body },
    { token, schema: AttentionAnswerAccepted, ...(commandId === undefined ? {} : { commandId }) },
  );
  return result.attention;
}
