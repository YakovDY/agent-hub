import { readEventData } from "@agent-hub/client/internal";
import {
  type EventEnvelope,
  EventTypes,
  type UpdateStatus,
  UpdatesChangedData,
} from "@agent-hub/contract";
import { useSyncExternalStore } from "react";
import { ApiError, NetworkError } from "../api/client.ts";
import {
  checkUpdates,
  configureUpdates,
  getUpdates,
  installUpdate,
  rollbackUpdate,
} from "../api/updates.ts";

/** `unknown`: not asked yet; `no`: an old core without the route, or a hub run from a checkout. */
export type UpdateSupport = "unknown" | "yes" | "no";

export interface UpdatesState {
  status: UpdateStatus | null;
  support: UpdateSupport;
  /** One of the card's own requests is in flight. */
  busy: boolean;
  /** The core's code of the last refusal (`update_busy`, `update_changed`...), or `network`. */
  error: string | null;
  /** The core wants the user's consent to the settings change (`update_settings_consent`). */
  consentDemanded: boolean;
  /** The core wants the user's consent to lose data on the way back (`update_data_loss`). */
  dataLossDemanded: boolean;
}

export const UPDATES_INITIAL: UpdatesState = {
  status: null,
  support: "unknown",
  busy: false,
  error: null,
  consentDemanded: false,
  dataLossDemanded: false,
};

/** The status an `updates.changed` event carries; null for any other or a malformed event. */
export function statusOfEvent(event: EventEnvelope): UpdateStatus | null {
  if (event.type !== EventTypes.updatesChanged) return null;
  return readEventData(UpdatesChangedData, event.data)?.updates ?? null;
}

/** What the store needs from the app (fakes in tests). */
export interface UpdatesDeps {
  authed: <T>(call: (token: string) => Promise<T>) => Promise<T>;
  socket: { onEvent(listener: (event: EventEnvelope) => void): () => void };
}

/**
 * FB-64 D4: the hub's update state for the settings card, the dots and the "installing" words of
 * the connection notice. Started by the shell once signed in; `load()` again after a core restart.
 */
export class UpdatesStore {
  private state: UpdatesState = UPDATES_INITIAL;
  private listeners = new Set<() => void>();
  private deps: UpdatesDeps | null = null;
  private off: (() => void) | null = null;

  getState = (): UpdatesState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private set(patch: Partial<UpdatesState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  private setStatus(status: UpdateStatus): void {
    this.set({ status, support: status.state === "off" ? "no" : "yes" });
  }

  start(deps: UpdatesDeps): void {
    if (this.deps === deps) return;
    this.stop();
    this.deps = deps;
    this.off = deps.socket.onEvent((event) => {
      const status = statusOfEvent(event);
      if (status !== null) this.setStatus(status);
    });
    void this.load();
  }

  stop(): void {
    this.off?.();
    this.off = null;
    this.deps = null;
    this.state = UPDATES_INITIAL;
    for (const listener of this.listeners) listener();
  }

  /** Reads the state; a 404 means an older core. A lost connection keeps what is known. */
  async load(): Promise<void> {
    const deps = this.deps;
    if (deps === null) return;
    try {
      this.setStatus(await deps.authed((token) => getUpdates(token)));
    } catch (error) {
      if (error instanceof ApiError && (error.status === 404 || error.status === 422)) {
        this.set({ support: "no" });
      }
    }
  }

  check(): Promise<void> {
    return this.run((token) => checkUpdates(token));
  }

  configure(autoInstall: boolean): Promise<void> {
    return this.run((token) => configureUpdates(token, autoInstall));
  }

  install(version: string, acceptSettings: boolean): Promise<void> {
    return this.run((token) => installUpdate(token, version, acceptSettings));
  }

  rollback(version: string, acceptDataLoss: boolean, acceptSettings = false): Promise<void> {
    return this.run((token) => rollbackUpdate(token, version, acceptDataLoss, acceptSettings));
  }

  /** The user dismissed the question; a later press asks again from the start. */
  clearDemands(): void {
    this.set({ consentDemanded: false, dataLossDemanded: false, error: null });
  }

  private async run(call: (token: string) => Promise<UpdateStatus>): Promise<void> {
    const deps = this.deps;
    if (deps === null || this.state.busy) return;
    this.set({ busy: true, error: null, consentDemanded: false, dataLossDemanded: false });
    try {
      const status = await deps.authed(call);
      this.set({ busy: false });
      this.setStatus(status);
    } catch (error) {
      if (error instanceof NetworkError) {
        this.set({ busy: false, error: "network" });
      } else if (error instanceof ApiError) {
        if (error.status === 404 || error.code === "unsupported") {
          this.set({ busy: false, support: "no" });
          return;
        }
        // No list of changes could be made: there is nothing to agree to, only to check again.
        const noPlan = error.details?.reason === "no_plan";
        this.set({
          busy: false,
          error: noPlan ? "no_plan" : error.code,
          consentDemanded: error.code === "update_settings_consent" && !noPlan,
          dataLossDemanded: error.code === "update_data_loss",
        });
        // Another version came or something runs: the card shows the fresh state.
        if (error.code === "update_changed" || error.code === "update_busy" || noPlan) {
          void this.load();
        }
      } else {
        this.set({ busy: false, error: "unknown" });
      }
    }
  }
}

/** The one store of the app. */
export const updatesStore = new UpdatesStore();

export function useUpdates(): UpdatesState {
  return useSyncExternalStore(updatesStore.subscribe, updatesStore.getState, updatesStore.getState);
}

/** An update is ready for the user to install: the quiet dot at the settings link. */
export function updateReady(state: Pick<UpdatesState, "status">): boolean {
  return state.status?.state === "ready";
}

/** The hub is switching versions now: a lost connection is expected, not an error. */
export function updateInstalling(state: Pick<UpdatesState, "status">): boolean {
  return state.status?.state === "installing";
}
