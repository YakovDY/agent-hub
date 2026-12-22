import { CommandOutcomeResult } from "@agent-hub/contract";
import { requestJson } from "./client.ts";

/** How long a question about an outcome may take: the hub asks the other computer itself. */
export const OUTCOME_TIMEOUT_MS = 20_000;

/** `POST /api/v1/command-outcomes` (FB-83 R5): what became of a command whose answer was lost. */
export function getCommandOutcome(token: string, commandId: string): Promise<CommandOutcomeResult> {
  return requestJson("/api/v1/command-outcomes", {
    body: { commandId },
    token,
    schema: CommandOutcomeResult,
    timeoutMs: OUTCOME_TIMEOUT_MS,
  });
}
