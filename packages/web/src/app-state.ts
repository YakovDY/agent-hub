import { useSyncExternalStore } from "react";
import { EventSocket } from "./api/events.ts";
import { fetchSnapshot } from "./api/projects.ts";
import { type SessionState, session } from "./auth/session.ts";
import { browserNotifierDeps, DesktopNotifier } from "./notify/desktop.ts";
import { navigate } from "./router.ts";
import { type RosterState, RosterStore } from "./state/roster.ts";

/** The one event socket of the app; it resumes from the roster store's position. */
export const events = new EventSocket({ session, resume: () => roster.position() });

/** The one roster store: snapshot, then the event socket (started by the store). */
export const roster: RosterStore = new RosterStore({
  socket: events,
  loadSnapshot: () => session.authed((token) => fetchSnapshot(token)),
});

/**
 * Desktop notifications of this window (E03 AD-57): one per `attention.opened` from the event
 * socket (never from the snapshot), while unfocused and opted in; closed on resolve.
 */
export const desktopNotifier = new DesktopNotifier(
  browserNotifierDeps({
    enabled: () => session.notifyStored(),
    projectName: (projectId) =>
      roster.getState().projects.find((p) => p.projectId === projectId)?.name ?? null,
    open: (path) => {
      window.focus();
      navigate(path);
    },
  }),
);
events.onEvent((event) => {
  void desktopNotifier.handle(event);
});

export function useSession(): SessionState {
  return useSyncExternalStore(session.subscribe, session.getState);
}

export function useRoster(): RosterState {
  return useSyncExternalStore(roster.subscribe, roster.getState);
}
