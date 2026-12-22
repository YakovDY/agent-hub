import type { AskReason, ProviderInfo } from "@agent-hub/contract";
import { ApiError, NetworkError } from "./api/client.ts";
import { type PlainKey, t } from "./i18n/uk.ts";
import { LEGACY_PROVIDER, providerText } from "./providers/capabilities.ts";
import { isOutdatedReason } from "./providers/machines.ts";

// Texts for refused or failed steer and ask commands, shared by the conversation page, the
// subagent rows and the meadow's bubbles (E05 story 3). They live here so the lazy meadow chunk
// does not import a page.

const STEER_REASON_TEXT: Record<string, PlainKey> = {
  not_live: "errors.steerReason.not_live",
  machine_offline: "errors.steerReason.machine_offline",
};

/**
 * Why the controls are disabled, with the core's reason code. The words come from the session's
 * provider (`steer_reason.<code>`), then the generic table, then a generic "cannot steer".
 */
export function steerReasonText(
  reason: string | null,
  provider: ProviderInfo = LEGACY_PROVIDER,
): string | null {
  if (reason === null) return null;
  // FB-83 R5: a hub too old to be controlled; the line names the computer.
  const machine = (provider as ProviderInfo).machine;
  if (machine && isOutdatedReason(reason)) {
    const text = t("machines.state.outdated", { name: machine.label });
    return `${text[0]?.toUpperCase()}${text.slice(1)}.`;
  }
  const fromProvider = providerText(provider, `steer_reason.${reason}`);
  const key = Object.hasOwn(STEER_REASON_TEXT, reason) ? STEER_REASON_TEXT[reason] : undefined;
  // With words for the reason, show only the words; the code is an internal detail. When only the
  // generic "cannot" text is left, the code is the only clue, so it stays.
  if (fromProvider !== null && fromProvider !== undefined) return fromProvider;
  if (key !== undefined) return t(key);
  return t("errors.withCode", { text: t("errors.steer.cannot"), code: reason });
}

const STEER_CODE_TEXT: Record<string, PlainKey> = {
  session_not_live: "errors.steer.session_not_live",
  session_not_working: "errors.steer.session_not_working",
  channel_busy: "errors.steer.channel_busy",
  channel_failed: "errors.steer.channel_failed",
  unsupported: "errors.steer.cannot",
  not_hub_held: "errors.steer.not_hub_held",
};

/** FB-83 R5: the refusals a command to another computer can end with, in any of them. */
export function machineFailureText(error: unknown): string | null {
  if (!(error instanceof ApiError)) return null;
  // A link that is down and a hub too old say so in `details.reason`.
  const reason = error.details?.reason;
  const code = reason === "machine_offline" || reason === "machine_outdated" ? reason : error.code;
  const key = Object.hasOwn(MACHINE_CODE_TEXT, code) ? MACHINE_CODE_TEXT[code] : undefined;
  return key === undefined ? null : t("errors.withCode", { text: t(key), code });
}

const MACHINE_CODE_TEXT: Record<string, PlainKey> = {
  unknown_outcome: "outcome.error.unknown_outcome",
  command_closed: "outcome.error.command_closed",
  right_missing: "outcome.error.right_missing",
  machine_offline: "outcome.error.machine_offline",
  machine_unreachable: "outcome.error.machine_unreachable",
  machine_outdated: "outcome.error.machine_outdated",
};

/** What a failed steer command means to the user; the core's code is always shown. */
export function steerFailureText(error: unknown): string {
  const machine = machineFailureText(error);
  if (machine !== null) return machine;
  if (error instanceof ApiError) {
    const key = Object.hasOwn(STEER_CODE_TEXT, error.code)
      ? STEER_CODE_TEXT[error.code]
      : undefined;
    return t("errors.withCode", { text: t(key ?? "errors.coreRefused"), code: error.code });
  }
  if (error instanceof NetworkError) return t("errors.networkDown");
  return t("errors.generic");
}

/** Why an ask cannot go, as the row says it (the core's `AskReason`). */
const ASK_REASON_TEXT = {
  parent_in_subagent_call: "subagents.askReason.parent_in_subagent_call",
  parent_busy: "subagents.askReason.parent_busy",
  already_asked: "subagents.askReason.already_asked",
  session_not_live: "subagents.askReason.session_not_live",
  no_message_channel: "subagents.askReason.no_message_channel",
  daily_cap: "subagents.askReason.daily_cap",
  auto_ask_off: "subagents.askReason.auto_ask_off",
  not_silent: "subagents.askReason.not_silent",
  after_restart: "subagents.askReason.after_restart",
} as const satisfies Record<AskReason, PlainKey>;

export function askReasonText(reason: string | null): string {
  const known = reason !== null && Object.hasOwn(ASK_REASON_TEXT, reason);
  return t(known ? ASK_REASON_TEXT[reason as AskReason] : "subagents.askReason.unknown");
}

/** What a failed ask means to the user; the core's code is always shown. */
export function askFailureText(error: unknown): string {
  if (error instanceof ApiError) {
    const reason = error.details?.reason;
    if (error.code === "ask_not_possible" && typeof reason === "string") {
      return t("errors.ask.notPossible", { reason: askReasonText(reason), code: reason });
    }
    return t("errors.ask.refused", { code: error.code });
  }
  if (error instanceof NetworkError) return t("errors.ask.network");
  return t("errors.ask.generic");
}
