/**
 * FB-129: the state of a session there is nothing to interrupt or stop in, in the place of those
 * two buttons; the sentence is its tooltip and name.
 */
import type { SessionState } from "@agent-hub/contract";
import { t } from "../i18n/uk.ts";
import { IconTip } from "./IconTip.tsx";

export type StateKind = "asleep" | "ended" | "away" | "other";

export function stateNote({
  state,
  reasonCode,
  reason,
  continues,
}: {
  state: SessionState | undefined;
  /** `steer.reason`. */
  reasonCode: string | null;
  /** Its words. */
  reason: string | null;
  /** A message continues the session. */
  continues: boolean;
}): { kind: StateKind; text: string } {
  const resting = state === "asleep" || state === "ended" ? state : null;
  const kind: StateKind = reasonCode === "machine_offline" ? "away" : (resting ?? "other");
  if (continues && (kind === "asleep" || kind === "ended")) {
    return { kind, text: t(`composer.state.${kind}`) };
  }
  const words = reason ?? t("composer.noControls");
  const sentence = /[.!?…]$/.test(words) ? words : `${words}.`;
  return { kind, text: continues ? `${sentence} ${t("composer.state.continues")}` : sentence };
}

const ICONS = {
  asleep: <path d="M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5z" />,
  ended: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M9 9l6 6M15 9l-6 6" />
    </>
  ),
  away: <path d="M7 18h9.5a4 4 0 0 0 1.2-7.8A6 6 0 0 0 7.3 8.5M6 10a4 4 0 0 0 .5 8M4 4l16 16" />,
  other: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5.5M12 7.6v.1" />
    </>
  ),
} as const;

export function SessionStateIcon({ kind, text }: { kind: StateKind; text: string }) {
  return (
    <IconTip label={text} className={`icon-btn session-state session-state-${kind}`}>
      <svg
        viewBox="0 0 24 24"
        width="18"
        height="18"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        {ICONS[kind]}
      </svg>
    </IconTip>
  );
}
