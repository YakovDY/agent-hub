import { ApiError, NetworkError } from "../api/client.ts";

const CONTINUE_CODE_TEXT: Record<string, string> = {
  session_live: "Something live holds this session; it cannot be continued in the hub now",
  session_not_found: "The hub cannot find this session under a registered project",
  transcript_unavailable: "The session's transcript could not be read; it may have been deleted",
  host_limit_reached: "Too many hub agents run already; stop one first",
  launch_failed: "The session could not be continued",
  bad_request: "The core refused this request",
};

/**
 * Continue, then open the continued session: `open` runs with the id the core returned, and
 * only when the continue was accepted; a refusal is rethrown for the caller to show.
 */
export async function continueAndOpen(
  send: () => Promise<{ sessionId: string }>,
  open: (sessionId: string) => void,
): Promise<void> {
  const { sessionId } = await send();
  open(sessionId);
}

/**
 * What a failed `sessions.continue` means to the user (history items and the conversation
 * composer); the core's code is always shown, with the holder (`session_live`) or the stage
 * (`launch_failed`) when the core gave one.
 */
export function continueFailureText(error: unknown): string {
  if (error instanceof ApiError) {
    const detail = error.details?.holder ?? error.details?.stage;
    const code = typeof detail === "string" ? `${error.code}: ${detail}` : error.code;
    return `${CONTINUE_CODE_TEXT[error.code] ?? "The core refused this"} (${code}).`;
  }
  if (error instanceof NetworkError) return "The core is not reachable.";
  return "Something went wrong.";
}
