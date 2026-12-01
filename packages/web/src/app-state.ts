import { useSyncExternalStore } from "react";
import { EventSocket, type SocketStatus } from "./api/events.ts";
import { type SessionState, session } from "./auth/session.ts";

/** The one event socket of the app, driven by the session. */
export const events = new EventSocket({ session });

export function useSession(): SessionState {
  return useSyncExternalStore(session.subscribe, session.getState);
}

export function useSocketStatus(): SocketStatus {
  return useSyncExternalStore(events.subscribeStatus, events.getStatus);
}
