import { CommandNames, SessionsRemoveAccepted } from "@agent-hub/contract";
import { sendCommand } from "./client.ts";

/**
 * `sessions.remove`: the hub hides the session until it is resumed; the agent, its process
 * and its files are not touched. The row leaves the sidebar when `session.removed` arrives.
 */
export async function removeSession(token: string, sessionId: string): Promise<void> {
  await sendCommand(
    CommandNames.sessionsRemove,
    { sessionId },
    { token, schema: SessionsRemoveAccepted },
  );
}
