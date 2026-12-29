import { SessionWarning as WarningCodes } from "@agent-hub/contract";
import { type PlainKey, t } from "../i18n/uk.ts";
import { LEGACY_PROVIDER, providerText, type WebProvider } from "../providers/capabilities.ts";

const WARNING_TEXT: Record<string, PlainKey> = {
  [WarningCodes.secondWriter]: "warning.secondWriter",
};

/** Warnings whose words belong to the session's provider (FB-49): code -> catalogue text. */
const PROVIDER_WARNING_TEXT: Record<string, string> = {
  [WarningCodes.continuedInHub]: "warning.continued_in_hub",
};

/**
 * What a `Session.warning` code means to the user (an unknown code, or one the provider's
 * catalogue has no words for, gets a generic text).
 */
export function warningText(code: string, provider: WebProvider = LEGACY_PROVIDER): string {
  if (Object.hasOwn(PROVIDER_WARNING_TEXT, code)) {
    return (
      providerText(provider, PROVIDER_WARNING_TEXT[code] as string) ??
      t("warning.unknown", { code })
    );
  }
  const key = Object.hasOwn(WARNING_TEXT, code) ? WARNING_TEXT[code] : undefined;
  return key === undefined ? t("warning.unknown", { code }) : t(key);
}

/** FB-131: how serious a warning is on the rail: the hub's own note is not an alarm. */
export function warningTone(code: string): "info" | "warn" {
  return code === WarningCodes.continuedInHub ? "info" : "warn";
}
