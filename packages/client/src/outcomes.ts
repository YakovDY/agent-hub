/** What became of a command whose answer was lost (FB-83 R5). */
import {
  COMMANDS,
  type CommandName,
  CommandOutcomeResult,
  type CommandRejected,
  ErrorCodes,
} from "@agent-hub/contract";
import { ApiError, requestJson, type Transport, toApiError } from "./client.ts";
import { type CommandResult, commandIdOf } from "./routes.ts";
import { NotPairedError } from "./session.ts";
import { type OnUnknown, readEventData, type Schema } from "./tolerant.ts";

/**
 * What the hub says about a command. `done`: it answered, and `response` is that answer, which may
 * be a refusal (`status: "rejected"` with the `error`). `running`: ask again. `never`: it did not
 * run and never will. `unknown`: nobody can tell.
 */
export type CommandOutcome<N extends CommandName = CommandName> =
  | { state: "done"; httpStatus: number; response: CommandResult<N> | CommandRejected }
  | { state: "running" }
  | { state: "never" }
  | { state: "unknown" };

/** What became of one press of the person (`hub.attempt`, `hub.settle`). */
export type Attempt<N extends CommandName = CommandName> =
  /** It ran. `result` is null when only that is known (an answer read later may lack parts). */
  | { state: "done"; result: CommandResult<N>["result"] | null }
  /** It did not run, and `error` says why. Pressing again is safe: with a new id. */
  | { state: "failed"; error: ApiError | NotPairedError }
  /** Nobody can tell whether it ran: the person has to look before pressing again. */
  | { state: "unknown" }
  /** No answer yet. Keep the id and the text, send nothing, and call `hub.settle` later. */
  | { state: "open"; commandId: string };

/** How long a question about an outcome may take: the hub asks the other computer itself. */
export const OUTCOME_TIMEOUT_MS = 20_000;

/** `POST /api/v1/command-outcomes`: what became of the command sent under `commandId`. */
export function getCommandOutcome<N extends CommandName = CommandName>(
  token: string,
  commandId: string,
  transport: Transport = {},
): Promise<CommandOutcome<N>> {
  return requestJson("/api/v1/command-outcomes", {
    ...transport,
    body: { commandId },
    token,
    // Strict: an answer this library cannot read must be asked again, never guessed.
    schema: { parse: (value) => CommandOutcomeResult.parse(value) as CommandOutcome<N> },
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

type Ask = <N extends CommandName>(commandId: string) => Promise<CommandOutcome<N>>;

/** Runs the command once; when its answer was lost, asks what became of it. */
export async function attemptOf<N extends CommandName>(
  name: N,
  commandId: string,
  run: () => Promise<CommandResult<N>>,
  ask: Ask,
  onUnknown?: OnUnknown,
): Promise<Attempt<N>> {
  try {
    return { state: "done", result: (await run()).result };
  } catch (error) {
    // A mistake in the call itself never became a command.
    if (commandIdOf(error) === undefined) throw error;
    // Only the hub's refusal and a missing pairing settle a command.
    if (!isUnsettled(error)) return { state: "failed", error: error as ApiError | NotPairedError };
    return settledOf(name, commandId, ask, onUnknown);
  }
}

/** Asks what became of `commandId`. A question that fails leaves it `open`. */
export async function settledOf<N extends CommandName>(
  name: N,
  commandId: string,
  ask: Ask,
  onUnknown?: OnUnknown,
): Promise<Attempt<N>> {
  let outcome: CommandOutcome<N>;
  try {
    outcome = await ask<N>(commandId);
  } catch (error) {
    // The hub (an older one too) does not know it, and will not later.
    if (error instanceof ApiError && error.status === 404) return { state: "unknown" };
    return { state: "open", commandId };
  }
  switch (outcome.state) {
    case "running":
      return { state: "open", commandId };
    case "never":
      return {
        state: "failed",
        error: new ApiError(409, ErrorCodes.commandClosed, "The command never ran.", commandId),
      };
    case "unknown":
      return { state: "unknown" };
  }
  if (outcome.httpStatus >= 300) {
    const error = toApiError(outcome.httpStatus, outcome.response);
    return isUnsettled(error) ? { state: "unknown" } : { state: "failed", error };
  }
  const schema = COMMANDS[name].accepted as Schema<unknown>;
  const answer = readEventData(schema, outcome.response, onUnknown) as CommandResult<N> | null;
  return { state: "done", result: answer?.result ?? null };
}
