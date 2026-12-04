import { type EventEnvelope, EventTypes, SessionRemovedData } from "@agent-hub/contract";
import { useEffect } from "react";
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
