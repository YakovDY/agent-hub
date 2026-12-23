import type { PermissionMode } from "@agent-hub/contract";
import { continueSession, sendMessage } from "../api/sessions.ts";
import { askSubagentStatus } from "../api/subagents.ts";
import { modePicks } from "../state/mode-picks.ts";
import type { PromptCommands } from "./model/prompt.ts";

/**
 * The meadow's only way to act (AD-82, AD-92): the three client commands the sidebar already
 * uses, called with the device token. One `commandId` per accepted nudge comes from the client's
 * `sendCommand`, which re-sends the same id after a network failure. No other command exists here.
 */
export function createCommands(
  authed: <T>(call: (token: string) => Promise<T>) => Promise<T>,
  /** FB-110: the mode a continue keeps, as the chat's chip would send it. */
  settingsOf: (sessionId: string) => { permissionMode?: PermissionMode } = () => ({}),
): PromptCommands {
  return {
    message: (sessionId, text) => authed((token) => sendMessage(token, sessionId, text)),
    continue: async (sessionId, text) => {
      const done = await authed((token) =>
        continueSession(token, { sessionId, text, ...settingsOf(sessionId) }),
      );
      modePicks.set(sessionId, null);
      return done;
    },
    ask: (sessionId, agentId) => authed((token) => askSubagentStatus(token, sessionId, agentId)),
  };
}
