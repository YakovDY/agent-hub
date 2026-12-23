/**
 * FB-110: pure logic of the composer's permission mode chip and of the change item: the words of
 * a mode, the choices a pick may send and the Ukrainian text of a switch.
 */
import {
  type ConversationPermissionChange,
  type OptionDescriptor,
  PermissionMode,
  type ProjectLaunch,
} from "@agent-hub/contract";
import { steerReasonText } from "../command-text.ts";
import { t } from "../i18n/uk.ts";
import {
  can,
  entryOfProvider,
  providerOf,
  providerText,
  type WebProvider,
} from "../providers/capabilities.ts";
import { modePicks } from "../state/mode-picks.ts";
import { type FieldOption, optionEntries } from "./OptionField.tsx";

/** The word of a mode in the provider's texts (`permission_mode.accept_edits`), else its name. */
export function modeName(provider: WebProvider, mode: string): string {
  const code = `permission_mode.${mode.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)}`;
  return providerText(provider, code) ?? mode;
}

/** The `permissions` option of the session's agent in the project's launch answer, or null. */
export function permissionsDescriptor(
  launch: ProjectLaunch,
  provider: WebProvider,
): OptionDescriptor | null {
  const entry = entryOfProvider(launch.providers, provider.id) ?? launch.providers[0];
  const options = entry?.options ?? [];
  // FB-83: another computer with several agents names an option by its agent.
  return (
    options.find((option) => option.id === "permissions") ??
    options.find((option) => option.id.endsWith(".permissions")) ??
    null
  );
}

/**
 * The rows of the chip's list: the launch form's choices that a switch may ask for. Never
 * `bypassPermissions`. The "from your settings" entry (value "") stays for a resting session
 * only, where it takes a choice back.
 */
export function modeChoices(
  descriptor: OptionDescriptor,
  provider: WebProvider,
  resting: boolean,
): FieldOption[] {
  return optionEntries(descriptor, provider).filter((entry) =>
    entry.value === ""
      ? resting
      : entry.value !== "bypassPermissions" &&
        (PermissionMode.options as readonly string[]).includes(entry.value),
  );
}

/** Why a read-only chip cannot switch, from `steer.permissionModeReason`. */
export function modeReasonText(reason: string | null | undefined, provider: WebProvider): string {
  if (reason === null || reason === undefined) return t("mode.reason.other");
  if (reason.startsWith("machine_")) {
    return steerReasonText(reason, provider) ?? t("mode.reason.other");
  }
  return providerText(provider, `mode_reason.${reason}`) ?? t("mode.reason.other");
}

/** The ends of a change item as words. */
export function modeChangeEnds(
  change: ConversationPermissionChange,
  name: (mode: string) => string,
): { from: string; to: string } {
  return {
    from: change.from === null ? t("mode.fromUnknown") : name(change.from),
    to: name(change.to),
  };
}

/**
 * The mode a continue asks for on behalf of a resting session: its last one, always said, so the
 * agent does not fall back to the settings while the chip shows something stricter. None when it
 * is not known or is one a continue never carries (`dontAsk`, `bypassPermissions`).
 */
export function carriedMode(last: string | null | undefined): PermissionMode | undefined {
  const mode = PermissionMode.safeParse(last);
  return mode.success && mode.data !== "bypassPermissions" ? mode.data : undefined;
}

/**
 * What `sessions.continue` sends, which is also what the resting chip shows. `choice` is the
 * user's pick: null = none yet, "" = the user's settings (nothing is sent).
 */
export function continueMode(
  choice: string | null,
  last: string | null | undefined,
): PermissionMode | undefined {
  return choice === null ? carriedMode(last) : carriedMode(choice);
}

/** The carried mode of a continue from a place without a chip (the meadow, the history). */
export function carriedSettings(
  rosterSession:
    | { sessionId: string; provider?: string | undefined; permissionMode?: string | null }
    | undefined,
  providers: readonly WebProvider[],
): { permissionMode?: PermissionMode } {
  if (!rosterSession || !can(providerOf(providers, rosterSession), "permissionMode")) return {};
  const pick = modePicks.get(rosterSession.sessionId);
  const mode = continueMode(pick, rosterSession.permissionMode);
  return mode === undefined ? {} : { permissionMode: mode };
}

/** A finished switch's answer and the roster version its request was sent at. */
export interface AppliedMode {
  mode: string | null;
  sentAt: number;
}

/** The mode of a running session: the answer only while the roster has not changed since. */
export function liveMode(
  applied: AppliedMode | null,
  rosterVersion: number,
  rosterMode: string | null | undefined,
): string | null {
  // A null answer is an answer: the mode is not known.
  if (applied !== null && applied.sentAt === rosterVersion) return applied.mode;
  return rosterMode ?? null;
}

/** "Режим дозволів: Питати → Лише план", also the text conversation search matches. */
export function modeChangeText(
  change: ConversationPermissionChange,
  name: (mode: string) => string,
): string {
  const { from, to } = modeChangeEnds(change, name);
  return `${t("mode.changeLabel")} ${from} → ${to}`;
}
