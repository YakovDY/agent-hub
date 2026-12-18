import { type EventEnvelope, EventTypes, SessionRemovedData } from "@agent-hub/contract";
import { useEffect, useRef } from "react";
import { events } from "../app-state.ts";
import { navigate } from "../router.ts";

/**
 * FB-16: the open conversation (or one of its subagent traces) closes when its own session is
 * removed from the hub by the user or with its project. `aged_out` and other sessions leave it.
 */
export function shouldCloseOnRemoval(
  event: Pick<EventEnvelope, "type" | "data">,
  sessionId: string,
): boolean {
  if (event.type !== EventTypes.sessionRemoved) return false;
  const parsed = SessionRemovedData.safeParse(event.data);
  if (!parsed.success || parsed.data.sessionId !== sessionId) return false;
  return parsed.data.reason === "user" || parsed.data.reason === "project_removed";
}

/**
 * FB-90: the open session aged out of the roster (not removed by the user): the page state is read
 * again, so a session the notice offered a restore for, or one that fell out of the window,
 * shows the right composer.
 */
export function shouldReloadOnAgedOut(
  event: Pick<EventEnvelope, "type" | "data">,
  sessionId: string,
): boolean {
  if (event.type !== EventTypes.sessionRemoved) return false;
  const parsed = SessionRemovedData.safeParse(event.data);
  return parsed.success && parsed.data.sessionId === sessionId && parsed.data.reason === "aged_out";
}

/** Reads the page state again when the open session leaves the roster with `aged_out`. */
export function useReloadOnAgedOut(sessionId: string, reload: () => void): void {
  const latest = useRef(reload);
  latest.current = reload;
  useEffect(
    () =>
      events.onEvent((event) => {
        if (shouldReloadOnAgedOut(event, sessionId)) latest.current();
      }),
    [sessionId],
  );
}

/** Replaces the history entry with `home` when the session of the open conversation goes. */
export function useCloseOnRemoval(sessionId: string, home: string): void {
  useEffect(
    () =>
      events.onEvent((event) => {
        if (shouldCloseOnRemoval(event, sessionId)) navigate(home, { replace: true });
      }),
    [sessionId, home],
  );
}
