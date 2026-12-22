// What went wrong, in words. Decide by `error.code`: the hub's `message` is for developers, and a
// newer hub may send a code that is not here.
import { NetworkError } from "./hub-client.js";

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
  machine_unreachable: "the computer of this agent cannot be reached",
  command_closed: "it never reached the agent",
};

/** `error`: what was thrown, or anything with a `code`. */
export function explain(error) {
  if (error instanceof NetworkError) return "the hub cannot be reached";
  return WORDS[error?.code] ?? `the hub refused it (${error?.code ?? "unknown reason"})`;
}
