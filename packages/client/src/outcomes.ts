/** What became of a command whose answer was lost (FB-83 R5). */
import { CommandOutcomeResult, ErrorCodes } from "@agent-hub/contract";
import { ApiError, requestJson, type Transport } from "./client.ts";
import { NotPairedError } from "./session.ts";

/** How long a question about an outcome may take: the hub asks the other computer itself. */
export const OUTCOME_TIMEOUT_MS = 20_000;

/** `POST /api/v1/command-outcomes`: what became of the command sent under `commandId`. */
export function getCommandOutcome(
  token: string,
  commandId: string,
  transport: Transport = {},
): Promise<CommandOutcomeResult> {
  return requestJson("/api/v1/command-outcomes", {
    ...transport,
    body: { commandId },
    token,
    // Strict: an answer this library cannot read must be asked again, never guessed.
    schema: { parse: (value) => CommandOutcomeResult.parse(value) },
    timeoutMs: OUTCOME_TIMEOUT_MS,
  });
}

/** Codes after which the command may or may not have run. */
const UNSETTLED_CODES: ReadonlySet<string> = new Set([
  ErrorCodes.unknownOutcome,
  ErrorCodes.internal,
  // No error envelope at all: a tunnel's or a proxy's own page.
  "unknown",
]);

const KNOWN_CODES: ReadonlySet<string> = new Set(Object.values(ErrorCodes));

/**
 * Whether a failed command may nevertheless have been delivered. When true, do not send the text
 * again: ask what became of its `commandId`.
 */
export function isUnsettled(error: unknown): boolean {
  if (error instanceof ApiError) {
    if (UNSETTLED_CODES.has(error.code)) return true;
    // A server's failure in words of a newer core or of something between: it proves nothing.
    return error.status >= 500 && !KNOWN_CODES.has(error.code);
  }
  // A lost connection, a time limit, an answer that cannot be read.
  return !(error instanceof NotPairedError);
}
