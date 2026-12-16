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
 * What a `Session.warning` code means to the user (an unknown code gets a generic text); null
 * when the code is the provider's own and its catalogue has no words for it.
 */
export function warningText(code: string, provider: WebProvider = LEGACY_PROVIDER): string | null {
  if (Object.hasOwn(PROVIDER_WARNING_TEXT, code)) {
    return providerText(provider, PROVIDER_WARNING_TEXT[code] as string);
  }
  const key = Object.hasOwn(WARNING_TEXT, code) ? WARNING_TEXT[code] : undefined;
  return key === undefined ? t("warning.unknown", { code }) : t(key);
}

/** The session's warning banner (AD-42, HL6); nothing when `warning` is null. */
export function SessionWarning({
  warning,
  provider = LEGACY_PROVIDER,
}: {
  warning: string | null;
  provider?: WebProvider;
}) {
  if (warning === null) return null;
  const text = warningText(warning, provider);
  if (text === null) return null;
  return (
    <p className="session-warning" role="alert" data-warning={warning}>
      {text}
    </p>
  );
}
