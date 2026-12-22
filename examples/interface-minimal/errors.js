// What went wrong, in words. Decide by `error.code`: the hub's `message` is for developers, and a
// newer hub may send a code that is not here.
import { ApiError, commandIdOf, isUnsettled, NetworkError } from "./hub-client.js";

const WORDS = {
  pairing_code_invalid: "that code is not right",
  pairing_code_expired: "that code has expired; run agent-hub pair again",
  pairing_locked: "too many wrong codes; wait a minute",
  rate_limited: "too many tries; wait a minute",
  session_not_found: "the hub no longer knows this agent",
  session_not_live: "the agent is not running any more",
  channel_busy: "the agent cannot take it right now",
  channel_failed: "the agent did not take it",
  already_resolved: "it was answered already",
  not_answerable: "it cannot be answered from the hub",
};

export function explain(error) {
  if (error instanceof NetworkError) return "the hub cannot be reached";
  const code = error instanceof ApiError ? error.code : error?.code;
  return WORDS[code] ?? `the hub refused it (${code ?? "unknown reason"})`;
}

/**
 * After a command failed: did it run? A lost answer does not mean a lost command, so ask the hub
 * before letting the person send the same thing again. Gives one of
 *   { state: "done" }               it ran
 *   { state: "failed", why }        it did not run; pressing again is safe
 *   { state: "unknown" }            nobody can tell; the person has to look
 *   { state: "open", commandId }    no answer yet; ask again later
 */
export async function whatBecameOf(hub, error) {
  const commandId = commandIdOf(error);
  if (!commandId || !isUnsettled(error)) return { state: "failed", why: explain(error) };
  return askOutcome(hub, commandId);
}

export async function askOutcome(hub, commandId) {
  const answer = await hub.outcome(commandId).catch(() => null);
  if (answer?.state === "done") {
    // The command's own answer, which may be a refusal.
    if (answer.httpStatus < 400) return { state: "done" };
    return { state: "failed", why: explain(answer.response.error) };
  }
  if (answer?.state === "never") return { state: "failed", why: "it never reached the agent" };
  if (answer?.state === "unknown") return { state: "unknown" };
  return { state: "open", commandId };
}
