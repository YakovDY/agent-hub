import { SessionWarning as WarningCodes } from "@agent-hub/contract";

const WARNING_TEXT: Record<string, string> = {
  [WarningCodes.continuedInHub]: "Do not continue this session in PhpStorm while the hub holds it.",
  [WarningCodes.secondWriter]:
    "Another process is also writing to this session. Its conversation may fork; the hub stops neither process.",
};

/** What a `Session.warning` code means to the user (an unknown code gets a generic text). */
export function warningText(code: string): string {
  return WARNING_TEXT[code] ?? `The hub flagged this session (${code}).`;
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
