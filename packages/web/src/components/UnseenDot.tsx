import type { Session } from "@agent-hub/contract";
import { t } from "../i18n/uk.ts";

/** FB-26: whether the core says the session's latest update was not seen in any hub client. */
export function hasUnseenUpdate(session: Pick<Session, "unseenTurnEndAt">): boolean {
  return session.unseenTurnEndAt !== null && session.unseenTurnEndAt !== undefined;
}

/**
 * The unseen-update dot (FB-26) in the project's colour (`--project-color` of the row, no
 * inline style of its own), placed before the session's status. Nothing when seen.
 */
export function UnseenDot({ session }: { session: Pick<Session, "unseenTurnEndAt"> }) {
  if (!hasUnseenUpdate(session)) return null;
  return (
    <span
      className="unseen-dot"
      role="img"
      title={t("session.unseenUpdateTitle")}
      aria-label={t("session.unseenUpdate")}
    />
  );
}
