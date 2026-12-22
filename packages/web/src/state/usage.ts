/**
 * FB-49 P8: the usage snapshots of the providers the open chat needs, memory only. `ensure`
 * reads a provider's snapshot once (404 = none, remembered until a `provider.usage` event),
 * `provider.usage` events replace it, a socket `ready`/`resync` reads the ensured ones again, and
 * `refresh` posts `providers.refreshUsage` and adopts its answer.
 */
import { readEventData } from "@agent-hub/client/internal";
import {
  type EventEnvelope,
  EventTypes,
  ProviderUsageData,
  type ReadyFrame,
  type ResyncFrame,
  type UsageSnapshot,
} from "@agent-hub/contract";
import { ApiError } from "../api/client.ts";

export interface UsageEntry {
  snapshot: UsageSnapshot | null;
  refreshing: boolean;
}

export type UsageState = ReadonlyMap<string, UsageEntry>;

export interface UsageStoreOptions {
  socket: {
    onEvent(listener: (event: EventEnvelope) => void): () => void;
    onControl(listener: (frame: ReadyFrame | ResyncFrame) => void): () => void;
  };
  /** Runs `action` with a valid token (the session's `authed`). */
  authed: <T>(action: (token: string) => Promise<T>) => Promise<T>;
  fetch: (token: string, provider: string) => Promise<UsageSnapshot>;
  refresh: (token: string, provider: string) => Promise<UsageSnapshot | null>;
}

const NONE: UsageEntry = { snapshot: null, refreshing: false };

export class UsageStore {
  private state: UsageState = new Map();
  private readonly ensured = new Set<string>();
  /** Bumped by every event or refresh result, so an older GET never overwrites a newer value. */
  private readonly versions = new Map<string, number>();
  private readonly loading = new Map<string, Promise<void>>();
  private readonly listeners = new Set<() => void>();
  private readonly options: UsageStoreOptions;

  constructor(options: UsageStoreOptions) {
    this.options = options;
    options.socket.onEvent((event) => {
      if (event.type !== EventTypes.providerUsage) return;
      const data = readEventData(ProviderUsageData, event.data);
      if (!data) return;
      this.ensured.add(data.provider);
      this.versions.set(data.provider, (this.versions.get(data.provider) ?? 0) + 1);
      this.set(data.provider, { snapshot: data.usage });
    });
    options.socket.onControl(() => {
      for (const provider of this.ensured) void this.load(provider);
    });
  }

  getState = (): UsageState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Reads the provider's snapshot once; later calls are no-ops. */
  ensure(provider: string): void {
    if (this.ensured.has(provider)) return;
    this.ensured.add(provider);
    void this.load(provider);
  }

  /** Posts `providers.refreshUsage`; a failure keeps the snapshot as it was. */
  async refresh(provider: string): Promise<void> {
    if (this.state.get(provider)?.refreshing) return;
    this.set(provider, { refreshing: true });
    try {
      const snapshot = await this.options.authed((token) => this.options.refresh(token, provider));
      this.versions.set(provider, (this.versions.get(provider) ?? 0) + 1);
      this.set(provider, { snapshot, refreshing: false });
    } catch {
      this.set(provider, { refreshing: false });
    }
  }

  private load(provider: string): Promise<void> {
    const running = this.loading.get(provider);
    if (running) return running;
    const started = this.versions.get(provider) ?? 0;
    const stale = () => (this.versions.get(provider) ?? 0) !== started;
    const run = (async () => {
      try {
        const snapshot = await this.options.authed((token) => this.options.fetch(token, provider));
        if (!stale()) this.set(provider, { snapshot });
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) {
          if (!stale()) this.set(provider, { snapshot: null });
        }
        // Any other failure: try again at the next `ensure` after a forgetting.
        else this.ensured.delete(provider);
      } finally {
        this.loading.delete(provider);
      }
    })();
    this.loading.set(provider, run);
    return run;
  }

  private set(provider: string, patch: Partial<UsageEntry>): void {
    const next = new Map(this.state);
    next.set(provider, { ...(this.state.get(provider) ?? NONE), ...patch });
    this.state = next;
    for (const listener of [...this.listeners]) listener();
  }
}
