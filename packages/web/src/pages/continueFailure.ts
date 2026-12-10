import { ApiError, NetworkError } from "../api/client.ts";
import { type PlainKey, t } from "../i18n/uk.ts";

const CONTINUE_CODE_TEXT: Record<string, PlainKey> = {
  session_live: "errors.continue.session_live",
  session_not_found: "errors.continue.session_not_found",
  transcript_unavailable: "errors.continue.transcript_unavailable",
  host_limit_reached: "errors.continue.host_limit_reached",
  launch_failed: "errors.continue.launch_failed",
  bad_request: "errors.continue.bad_request",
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
    const key = Object.hasOwn(CONTINUE_CODE_TEXT, error.code)
      ? CONTINUE_CODE_TEXT[error.code]
      : undefined;
    return t("errors.withCode", { text: t(key ?? "errors.coreRefused"), code });
  }
  if (error instanceof NetworkError) return t("errors.networkDown");
  return t("errors.generic");
}

const TAKE_OVER_CODES = new Set(["channel_busy", "unsupported", "channel_failed"]);

/**
 * What a failed "Continue in hub" take-over means to the user (FB-7 part 2): the core's
 * `channel_busy`, `unsupported` and `channel_failed` with their `reason` or `stage`, each with
 * the code shown; every other failure reads as a failed continue.
 */
export function takeOverFailureText(error: unknown): string {
  if (error instanceof ApiError && TAKE_OVER_CODES.has(error.code)) {
    const detail = error.details?.reason ?? error.details?.stage;
    const known: Record<string, PlainKey> = {
      turn_running: "errors.takeOver.turn_running",
      take_over_in_progress: "errors.takeOver.take_over_in_progress",
      release_not_offered: "errors.takeOver.release_not_offered",
      release: "errors.takeOver.release",
      exit: "errors.takeOver.exit",
    };
    const stage = error.details?.stage;
    // `channel_failed` with a stage names the stage, even when it also carries a reason.
    const key = typeof stage === "string" ? stage : detail;
    const text = typeof key === "string" && Object.hasOwn(known, key) ? known[key] : undefined;
    const code = typeof detail === "string" ? `${error.code}: ${detail}` : error.code;
    return t("errors.withCode", { text: t(text ?? "errors.coreRefused"), code });
  }
  return continueFailureText(error);
}
