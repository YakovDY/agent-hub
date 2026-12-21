import { events } from "./app-state.ts";
import { session } from "./auth/session.ts";
import { type UpdatesDeps, updatesStore } from "./state/updates.ts";

const DEPS: UpdatesDeps = { authed: (call) => session.authed(call), socket: events };

/** Starts the updates store with the app's session and event socket (FB-64 D4). */
export function startUpdates(): void {
  updatesStore.start(DEPS);
}

/** Signed out: forgets the update state. */
export function stopUpdates(): void {
  updatesStore.stop();
}

/** A new core epoch (the core restarted, maybe on a new version): reads the state again. */
export function reloadUpdates(): void {
  void updatesStore.load();
}
