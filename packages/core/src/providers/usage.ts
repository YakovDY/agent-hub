/**
 * FB-49 P8: the core's generic usage scheduler (AD-113). It never knows what a provider's usage
 * is: it runs op `usage.refresh` through an injected `call`, keeps the answer as the provider's
 * snapshot through `adopt`, and decides when to ask:
 *
 * - when the first event socket connects (and a snapshot is missing or older than `intervalMs`),
 * - every `intervalMs` while at least one socket is connected (the timer stops at zero sockets),
 * - on command (`providers.refreshUsage`),
 * - when a provider comes (back) on while sockets are connected.
 *
 * At most one op per `minIntervalMs` per provider: a call inside the window answers the cached
 * snapshot, concurrent calls share one in-flight op. `refresh` never throws: a failed op is
 * logged by provider id and code only and the cached snapshot stays.
 */
import type { UsageSnapshot } from "@agent-hub/contract";
import { PROVIDER_V2_LIMITS } from "@agent-hub/contract/provider/v2";
import type { Logger } from "../log.ts";

export interface UsageProviderState {
  id: string;
  /** `capabilities.usage`. */
  usage: boolean;
  /** `state === "on"`. */
  on: boolean;
}

export interface UsageServiceOptions {
  providers: () => UsageProviderState[];
  cached: (provider: string) => UsageSnapshot | null;
  call: (provider: string) => Promise<UsageSnapshot | null>;
  adopt: (provider: string, usage: UsageSnapshot | null) => void;
  log: Logger;
  now?: () => number;
  intervalMs?: number;
  minIntervalMs?: number;
}

export const USAGE_INTERVAL_MS = 300_000;

export class UsageService {
  private readonly options: UsageServiceOptions;
  private readonly now: () => number;
  private readonly intervalMs: number;
  private readonly minIntervalMs: number;
  private readonly inflight = new Map<string, Promise<UsageSnapshot | null>>();
  private readonly lastAttempt = new Map<string, number>();
  private timer: NodeJS.Timeout | null = null;
  private sockets = 0;
  private stopped = false;

  constructor(options: UsageServiceOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.intervalMs = options.intervalMs ?? USAGE_INTERVAL_MS;
    this.minIntervalMs = options.minIntervalMs ?? PROVIDER_V2_LIMITS.usageRefreshMinIntervalMs;
  }

  /** The provider's cached snapshot, or null. */
  get(provider: string): UsageSnapshot | null {
    return this.options.cached(provider);
  }

  /** The provider is connected, not off, and declares `usage`. */
  has(provider: string): boolean {
    return this.options.providers().some((p) => p.id === provider && p.usage && p.on);
  }

  /** Refreshes one provider (throttled, deduplicated); never throws. */
  refresh(provider: string): Promise<UsageSnapshot | null> {
    const running = this.inflight.get(provider);
    if (running !== undefined) return running;
    const last = this.lastAttempt.get(provider);
    if (last !== undefined && this.now() - last < this.minIntervalMs) {
      return Promise.resolve(this.get(provider));
    }
    this.lastAttempt.set(provider, this.now());
    const started = this.now();
    const run = (async () => {
      try {
        const value = await this.options.call(provider);
        this.options.adopt(provider, value);
        return value;
      } catch (error) {
        const code = (error as { code?: unknown } | null)?.code;
        this.options.log.warn("usage_refresh_failed", {
          provider,
          code: typeof code === "string" ? code : "error",
          ms: this.now() - started,
        });
        return this.get(provider);
      } finally {
        this.inflight.delete(provider);
      }
    })();
    this.inflight.set(provider, run);
    return run;
  }

  /** The event-socket count changed (0 -> n starts the schedule, n -> 0 stops it). */
  clients(count: number): void {
    if (this.stopped) return;
    const before = this.sockets;
    this.sockets = count;
    if (count === 0) {
      if (this.timer !== null) clearInterval(this.timer);
      this.timer = null;
      return;
    }
    if (before === 0) {
      this.refreshStale();
      this.timer = setInterval(() => this.refreshStale(true), this.intervalMs);
      this.timer.unref();
    }
  }

  /** A provider came (back) on: refresh it when a client is connected and its snapshot is stale. */
  providerOn(provider: string): void {
    if (this.stopped || this.sockets === 0 || !this.has(provider)) return;
    if (this.isStale(provider)) void this.refresh(provider);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  private isStale(provider: string, periodic = false): boolean {
    const snapshot = this.get(provider);
    if (snapshot === null) return true;
    const age = this.now() - Date.parse(snapshot.fetchedAt);
    // The periodic tick refreshes everything: the clock of `fetchedAt` is the plugin's.
    return periodic || Number.isNaN(age) || age >= this.intervalMs;
  }

  private refreshStale(periodic = false): void {
    for (const p of this.options.providers()) {
      if (p.usage && p.on && this.isStale(p.id, periodic)) void this.refresh(p.id);
    }
  }
}
