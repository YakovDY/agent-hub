import {
  CommandNames,
  type SendResult,
  SubagentsAskStatusAccepted,
  SubagentsMarkFalseAlarmAccepted,
} from "@agent-hub/contract";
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

/**
 * `subagents.markFalseAlarm` (E04 AD-67): marks a flagged episode "not stuck" (`falseAlarm`
 * true) or undoes the mark. Idempotent per episode and value in the core.
 */
export async function markFalseAlarm(
  token: string,
  target: { sessionId: string; agentId: string; episodeId: string; falseAlarm: boolean },
): Promise<{ episodeId: string; falseAlarm: boolean }> {
  const { result } = await sendCommand(CommandNames.subagentsMarkFalseAlarm, target, {
    token,
    schema: SubagentsMarkFalseAlarmAccepted,
  });
  return result;
}
