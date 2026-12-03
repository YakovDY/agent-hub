import { CommandNames, type SendResult, SubagentsAskStatusAccepted } from "@agent-hub/contract";
import { sendCommand } from "./client.ts";

/**
 * `subagents.askStatus` (E04 AD-66): asks the parent session of a silent or flagged background
 * subagent for status with the hub's fixed text. The reply is never read by the core.
 */
export async function askSubagentStatus(
  token: string,
  sessionId: string,
  agentId: string,
): Promise<SendResult> {
  const { result } = await sendCommand(
    CommandNames.subagentsAskStatus,
    { sessionId, agentId },
    { token, schema: SubagentsAskStatusAccepted },
  );
  return result;
}
