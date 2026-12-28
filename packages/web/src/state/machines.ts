import { readEventData } from "@agent-hub/client/internal";
import {
  DeviceRight,
  type EventEnvelope,
  EventTypes,
  type Machine,
  MachineList,
  type MachinePairing,
  PairRequestList,
  type PendingPairRequest,
  type PendingRightsRequest,
  type ReachableComputer,
  type ReadyFrame,
  type ResyncFrame,
} from "@agent-hub/contract";
import { useSyncExternalStore } from "react";
import { ApiError } from "../api/client.ts";
import { listDevices } from "../api/devices.ts";
import {
  answerPairRequest,
  cancelMachinePairing,
  getMachines,
  getPairRequests,
  type PairTarget,
  pairMachine,
  reconnectMachine,
  removeMachine,
  renameMachine,
  setDeviceRights,
} from "../api/machines.ts";

/** The rights this page can name; each once. */
export function knownRights(rights: readonly string[] | undefined): DeviceRight[] {
  return DeviceRight.options.filter((right) => rights?.includes(right));
}

/** What the stores need from the app (fakes in tests). */
export interface MachinesDeps {
  authed: <T>(call: (token: string) => Promise<T>) => Promise<T>;
  socket: {
    onEvent(listener: (event: EventEnvelope) => void): () => void;
    onControl(listener: (frame: ReadyFrame | ResyncFrame) => void): () => void;
  };
}

/** Events were lost for good (`resync`, also of the same core run): what is shown is read again. */
function onResync(socket: MachinesDeps["socket"], read: () => void): () => void {
  return socket.onControl((frame) => {
    if (frame.op === "resync") read();
  });
}

class Store<S> {
  protected state: S;
  private listeners = new Set<() => void>();
  constructor(initial: S) {
    this.state = initial;
  }
  getState = (): S => this.state;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  protected set(patch: Partial<S>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
}

export interface MachinesState {
  /** `no`: a core without machines (404); nothing of them is shown. */
  support: "unknown" | "yes" | "no";
  items: readonly Machine[];
  pairings: readonly MachinePairing[];
  /** FB-116: computers a linked one knows that are not added here; empty from an older hub. */
  reachable: readonly ReachableComputer[];
  failed: boolean;
}

/** The other computers this hub shows: `GET /machines`, then `machines.changed`. */
export class MachinesStore extends Store<MachinesState> {
  private deps: MachinesDeps | null = null;
  private off: (() => void) | null = null;
  /** Bumped by every event, so an older answer of `load` never overwrites a newer list. */
  private version = 0;

  constructor() {
    super({ support: "unknown", items: [], pairings: [], reachable: [], failed: false });
  }

  start(deps: MachinesDeps): void {
    if (this.deps === deps) return;
    this.off?.();
    this.deps = deps;
    const offControl = onResync(deps.socket, () => void this.load());
    const offEvent = deps.socket.onEvent((event) => {
      if (event.type !== EventTypes.machinesChanged) return;
      const data = readEventData(MachineList, event.data);
      if (!data) return;
      this.version += 1;
      this.set({ ...data, reachable: data.reachable ?? [], support: "yes", failed: false });
    });
    this.off = () => {
      offControl();
      offEvent();
    };
  }

  private need(): MachinesDeps {
    if (this.deps === null) throw new Error("machines store not started");
    return this.deps;
  }

  async load(): Promise<void> {
    const at = this.version;
    try {
      const list = await this.need().authed(getMachines);
      if (at !== this.version) return;
      this.set({ ...list, reachable: list.reachable ?? [], support: "yes", failed: false });
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) this.set({ support: "no" });
      else if (at === this.version) this.set({ failed: true });
    }
  }

  private keep(machine: Machine): void {
    const rest = this.state.items.filter((m) => m.id !== machine.id);
    const at = this.state.items.findIndex((m) => m.id === machine.id);
    rest.splice(at < 0 ? rest.length : at, 0, machine);
    this.set({ items: rest });
  }

  /** `closed`: the dialog went away; a pairing that starts after that is cancelled at once. */
  async pair(target: PairTarget, closed?: AbortSignal) {
    const result = await this.need().authed((token) => pairMachine(token, target));
    if (closed?.aborted && result.pairing !== null) {
      await this.cancelPairing(result.pairing.pairingId);
      return result;
    }
    if (result.machine !== null) this.keep(result.machine);
    const { pairing } = result;
    // An event may already have told of it: the newer word wins.
    if (pairing !== null && !this.state.pairings.some((p) => p.pairingId === pairing.pairingId)) {
      this.set({ pairings: [...this.state.pairings, pairing] });
    }
    return result;
  }

  async cancelPairing(pairingId: string): Promise<void> {
    await this.need().authed((token) => cancelMachinePairing(token, pairingId));
    this.set({ pairings: this.state.pairings.filter((p) => p.pairingId !== pairingId) });
  }

  async rename(id: string, label: string): Promise<void> {
    this.keep(await this.need().authed((token) => renameMachine(token, id, label)));
  }

  async reconnect(id: string): Promise<void> {
    this.keep(await this.need().authed((token) => reconnectMachine(token, id)));
  }

  async remove(id: string): Promise<{ revoked: boolean }> {
    const result = await this.need().authed((token) => removeMachine(token, id));
    this.set({ items: this.state.items.filter((m) => m.id !== id) });
    return result;
  }
}

export interface PairRequestsState {
  /** Requests of other hubs waiting for this user, oldest first. */
  items: readonly PendingPairRequest[];
  /** FB-104: paired hubs asking for one more right, oldest first. */
  rights: readonly PendingRightsRequest[];
}

/** How often the core is asked again while a request shows. */
export const PAIR_REQUESTS_POLL_MS = 5000;

/**
 * FB-99: the requests another hub made to this one: `GET`, then `pairRequests.changed`. No event
 * tells of an expiry, and this device's clock may be wrong, so while a request shows the core is
 * asked again: it lists only what can still be answered.
 */
export class PairRequestsStore extends Store<PairRequestsState> {
  private deps: MachinesDeps | null = null;
  private off: (() => void) | null = null;
  private version = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    super({ items: [], rights: [] });
  }

  start(deps: MachinesDeps): void {
    if (this.deps === deps) return;
    this.stop();
    this.deps = deps;
    const offControl = onResync(deps.socket, () => void this.load());
    const offEvent = deps.socket.onEvent((event) => {
      if (event.type !== EventTypes.pairRequestsChanged) return;
      const data = readEventData(PairRequestList, event.data);
      if (data) this.take(data);
    });
    this.off = () => {
      offControl();
      offEvent();
    };
  }

  stop(): void {
    this.off?.();
    this.off = null;
    this.deps = null;
    this.version += 1;
    this.set({ items: [], rights: [] });
    this.watch();
  }

  /** Asks again later while something shows. */
  private watch(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer =
      this.deps === null || this.state.items.length + this.state.rights.length === 0
        ? null
        : setTimeout(() => void this.load(), PAIR_REQUESTS_POLL_MS);
  }

  private take(list: PairRequestList): void {
    this.version += 1;
    const oldestFirst = <T extends { createdAt: string }>(all: readonly T[]): T[] =>
      [...all].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
    this.set({ items: oldestFirst(list.items), rights: oldestFirst(list.rightsRequests ?? []) });
    this.watch();
  }

  async load(): Promise<void> {
    if (this.deps === null) return;
    const at = this.version;
    try {
      const list = await this.deps.authed(getPairRequests);
      if (at === this.version) this.take(list);
    } catch {
      // A core without pairing, or no link: the event brings the list.
      this.watch();
    }
  }

  /** Allow or decline. A request that is gone meanwhile leaves the list without an error. */
  async answer(requestId: string, accept: boolean): Promise<void> {
    if (this.deps === null) return;
    // What the dialog of this request named: nothing else is granted.
    const named = knownRights(this.state.items.find((r) => r.requestId === requestId)?.rights);
    try {
      await this.deps.authed((token) => answerPairRequest(token, requestId, accept, named));
    } catch (error) {
      if (!(error instanceof ApiError && error.code === "pair_request_not_found")) throw error;
    }
    this.take({
      items: this.state.items.filter((r) => r.requestId !== requestId),
      rightsRequests: [...this.state.rights],
    });
  }

  /**
   * FB-104: allow adds what was asked to what the device has; decline writes back what it has,
   * which ends the request.
   */
  async answerRights(request: PendingRightsRequest, accept: boolean): Promise<void> {
    if (this.deps === null) return;
    try {
      await this.deps.authed(async (token) => {
        const device = (await listDevices(token)).find((d) => d.deviceId === request.deviceId);
        // Revoked meanwhile: there is nothing to answer.
        if (!device) return;
        // The command replaces the list: what the device has is kept, allowed or not.
        const has = knownRights(device.rights);
        const next = accept ? knownRights([...has, ...request.rights]) : has;
        await setDeviceRights(token, request.deviceId, next);
      });
    } catch (error) {
      if (!(error instanceof ApiError && error.code === "device_not_found")) throw error;
    }
    this.take({
      items: [...this.state.items],
      rightsRequests: this.state.rights.filter((r) => r.deviceId !== request.deviceId),
    });
  }
}

export const machinesStore = new MachinesStore();
export const pairRequestsStore = new PairRequestsStore();

export function useMachines(): MachinesState {
  return useSyncExternalStore(
    machinesStore.subscribe,
    machinesStore.getState,
    machinesStore.getState,
  );
}

export function usePairRequests(): PairRequestsState {
  return useSyncExternalStore(
    pairRequestsStore.subscribe,
    pairRequestsStore.getState,
    pairRequestsStore.getState,
  );
}
