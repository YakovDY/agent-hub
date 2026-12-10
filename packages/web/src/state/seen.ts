import { useEffect } from "react";
import { markSeen } from "../api/sessions.ts";
import { session as authSession } from "../auth/session.ts";

/** A short pause so a turn that ends while the conversation is open is marked once, calmly. */
export const SEEN_DEBOUNCE_MS = 400;

/** Whether the page is in front of the user (not a background tab or a locked screen). */
export function pageVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState === "visible";
}

/**
 * FB-26: while a session's conversation is shown on a visible page, marks its unseen update
 * seen (`sessions.markSeen`, once per update; the core clears it on every device). A turn that
 * ends while it is open arrives as a new `unseenTurnEndAt` and is marked after a short
 * debounce; a hidden page marks nothing until it becomes visible. A failure is ignored: the
 * marker stays and the next change or visibility event tries again.
 */
export function useMarkSeen(
  sessionId: string,
  unseenTurnEndAt: string | null | undefined,
  enabled = true,
): void {
  useEffect(() => {
    if (!enabled || unseenTurnEndAt === null || unseenTurnEndAt === undefined) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const cancel = () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    };
    const arm = () => {
      cancel();
      if (!pageVisible()) return;
      timer = setTimeout(() => {
        timer = null;
        if (!pageVisible()) return;
        void authSession
          .authed((token) => markSeen(token, sessionId, unseenTurnEndAt))
          .catch(() => undefined);
      }, SEEN_DEBOUNCE_MS);
    };
    arm();
    document.addEventListener("visibilitychange", arm);
    return () => {
      cancel();
      document.removeEventListener("visibilitychange", arm);
    };
  }, [sessionId, unseenTurnEndAt, enabled]);
}
