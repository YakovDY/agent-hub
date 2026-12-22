import { readEventData } from "@agent-hub/client/internal";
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
  const data = readEventData(SessionRemovedData, event.data);
  if (!data || data.sessionId !== sessionId) return false;
  return data.reason === "user" || data.reason === "project_removed";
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
  const data = readEventData(SessionRemovedData, event.data);
  return data?.sessionId === sessionId && data.reason === "aged_out";
}

/**
 * Whether the session just left the roster (it was there before, is not now): an `aged_out`
 * event, a reconnect from a snapshot without it, or any other way out.
 */
export function leftRoster(wasPresent: boolean, isPresent: boolean): boolean {
  return wasPresent && !isPresent;
}

/**
 * Refreshes the page's `live`/`removed` (`refreshStatus`, not a reload: the items and the scroll
 * stay) when the open session leaves the roster with `aged_out` or goes from present to absent.
 * Never for a subagent trace (`enabled` false).
 */
export function useRefreshStatusOnLeave(
  sessionId: string,
  present: boolean,
  refresh: () => void,
  enabled: boolean,
): void {
  const latest = useRef(refresh);
  latest.current = refresh;
  const was = useRef(present);
  useEffect(() => {
    if (enabled && leftRoster(was.current, present)) latest.current();
    was.current = present;
  }, [present, enabled]);
  useEffect(
    () =>
      enabled
        ? events.onEvent((event) => {
            if (shouldReloadOnAgedOut(event, sessionId)) latest.current();
          })
        : undefined,
    [sessionId, enabled],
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
