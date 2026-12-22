import { events } from "./app-state.ts";
import { session } from "./auth/session.ts";
import { type MachinesDeps, machinesStore, pairRequestsStore } from "./state/machines.ts";

let deps: MachinesDeps | null = null;
/** Built on first use: a test that mocks the app's state can still import the cards. */
const DEPS = (): MachinesDeps => {
  deps ??= { authed: (call) => session.authed(call), socket: events };
  return deps;
};

/** Starts the computers' store and reads it (again). */
export function loadMachines(): void {
  machinesStore.start(DEPS());
  void machinesStore.load();
}

export function loadPairRequests(): void {
  pairRequestsStore.start(DEPS());
  void pairRequestsStore.load();
}

export function stopPairRequests(): void {
  pairRequestsStore.stop();
}
