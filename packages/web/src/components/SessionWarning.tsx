import { SessionWarning as WarningCodes } from "@agent-hub/contract";
import { type PlainKey, t } from "../i18n/uk.ts";

const WARNING_TEXT: Record<string, PlainKey> = {
  [WarningCodes.continuedInHub]: "warning.continuedInHub",
  [WarningCodes.secondWriter]: "warning.secondWriter",
};

/** What a `Session.warning` code means to the user (an unknown code gets a generic text). */
export function warningText(code: string): string {
  const key = Object.hasOwn(WARNING_TEXT, code) ? WARNING_TEXT[code] : undefined;
  return key === undefined ? t("warning.unknown", { code }) : t(key);
}

/** The session's warning banner (AD-42, HL6); nothing when `warning` is null. */
export function SessionWarning({ warning }: { warning: string | null }) {
  if (warning === null) return null;
  return (
    <p className="session-warning" role="alert" data-warning={warning}>
      {warningText(warning)}
    </p>
  );
}
