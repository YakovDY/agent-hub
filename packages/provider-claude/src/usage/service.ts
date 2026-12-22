/**
 * FB-49 P8: the Claude plugin's usage state. `refresh()` is op `usage.refresh` (the source, then
 * the snapshot); `hostReported` merges the `rate_limit` windows of hosted sessions and emits
 * `usage.updated` only when something visible changed; `restore` rebuilds the state from the
 * stored raw usage at a cold start. The raw state lives in plugin storage (key `usage`), the
 * snapshot only in the core's memory. Logs carry result codes only (AD-105).
 */
import type { UsageSnapshot } from "@agent-hub/contract";
import type { Logger } from "@agent-hub/platform/log";
import type { RateLimitWindow } from "@agent-hub/session-host/protocol";
import { buildSnapshot, mergeRateLimit } from "./snapshot.ts";
import type { RawUsage, RawWindow, ReadUsage } from "./source.ts";

/** A stored raw usage older than this is ignored at start. */
export const USAGE_RESTORE_MAX_AGE_MS = 6 * 3_600_000;

export interface ClaudeUsageOptions {
  read: ReadUsage;
  /** Sends `usage.updated`. */
  emit: (snapshot: UsageSnapshot) => void;
  /** Writes (or, with null, deletes) the stored raw usage. */
  persist: (raw: RawUsage | null) => void;
  log: Logger;
  locale?: string;
  now?: () => number;
}

function validWindow(value: unknown): value is RawWindow {
  const w = value as Record<string, unknown> | null;
  return (
    w !== null &&
    typeof w === "object" &&
    typeof w.key === "string" &&
    typeof w.usedPct === "number" &&
    Number.isFinite(w.usedPct) &&
    (w.resetsAt === null || typeof w.resetsAt === "string")
  );
}

function validRaw(value: unknown): value is RawUsage {
  const raw = value as Record<string, unknown> | null;
  return (
    raw !== null &&
    typeof raw === "object" &&
    (raw.plan === null || typeof raw.plan === "string") &&
    (raw.auth === null || typeof raw.auth === "string") &&
    typeof raw.available === "boolean" &&
    typeof raw.fetchedAt === "string" &&
    Array.isArray(raw.windows) &&
    raw.windows.length <= 16 &&
    raw.windows.every(validWindow)
  );
}

export class ClaudeUsage {
  private raw: RawUsage | null = null;
  private locale: string;
  private readonly options: ClaudeUsageOptions;
  private readonly now: () => number;

  constructor(options: ClaudeUsageOptions) {
    this.options = options;
    this.locale = options.locale ?? "uk";
    this.now = options.now ?? Date.now;
  }

  setLocale(locale: string): void {
    this.locale = locale;
  }

  /** The current snapshot, or null when nothing is known. */
  snapshot(): UsageSnapshot | null {
    return this.raw === null ? null : buildSnapshot(this.raw, this.locale);
  }

  /** Op `usage.refresh`: asks the SDK; a missing method answers null; an error throws. */
  async refresh(): Promise<UsageSnapshot | null> {
    const started = this.now();
    let raw: RawUsage | null;
    try {
      raw = await this.options.read();
    } catch (error) {
      this.options.log.warn("usage_source_failed", {
        provider: "claude",
        code: error instanceof Error && error.message === "usage_timeout" ? "timeout" : "error",
        ms: this.now() - started,
      });
      throw error;
    }
    this.raw = raw;
    this.options.persist(raw);
    this.options.log.info("usage_source_done", {
      provider: "claude",
      code: raw === null ? "none" : "ok",
      ms: this.now() - started,
    });
    return this.snapshot();
  }

  /** The windows a hosted session reported; emits only when a rounded value or reset changed. */
  hostReported(windows: readonly RateLimitWindow[], at: string): void {
    const merged = mergeRateLimit(this.raw, windows, at);
    if (!merged.changed) return;
    this.raw = merged.raw;
    this.options.persist(merged.raw);
    const snapshot = this.snapshot();
    if (snapshot !== null) this.options.emit(snapshot);
  }

  /** Cold start: adopts the stored raw usage when it is younger than 6 h and well formed. */
  restore(stored: unknown): UsageSnapshot | null {
    if (!validRaw(stored)) return null;
    const at = Date.parse(stored.fetchedAt);
    if (
      Number.isNaN(at) ||
      this.now() - at >= USAGE_RESTORE_MAX_AGE_MS ||
      at > this.now() + 60_000
    ) {
      return null;
    }
    this.raw = stored;
    return this.snapshot();
  }
}
