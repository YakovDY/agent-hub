/**
 * FB-49 P11: the Claude plugin's context-window fill, one typed value per session.
 *
 * The current value is the host's exact value while its host lives; afterwards the host value
 * unless the transcript reading is newer than it; with no host value the reading (an estimate
 * against the window learned per model). A null reading newer than a dead host's value
 * (compaction) cannot be dated, so it clears only sessions without a host value. `detail` answers
 * only while the current value is the host's. `onChange` fires only when usedTokens, limitTokens
 * or approximate changed, never twice within 10 s (counted from the last non-null call, plus a
 * margin; the last value is never lost: a trailing timer sends it), and a null goes out at once.
 * Memory only (the windows are the one stored thing); logs carry error names only.
 */
import type { ContextCategory, SessionContext } from "@agent-hub/contract";
import { PROVIDER_V2_LIMITS } from "@agent-hub/contract/provider/v2";
import type { Logger } from "@agent-hub/platform/log";
import type { ContextFrame } from "@agent-hub/session-host/protocol";
import type { ContextReading } from "./transcript.ts";
import { ContextWindows } from "./windows.ts";

/** Sessions kept; the oldest is dropped beyond this. */
export const CONTEXT_SESSIONS_MAX = 500;
const MARGIN_MS = 250;

const LABELS: Record<string, { uk: string; en: string }> = {
  system_prompt: { uk: "Системний промпт", en: "System prompt" },
  system_tools: { uk: "Інструменти", en: "Tools" },
  mcp_tools: { uk: "Інструменти MCP", en: "MCP tools" },
  mcp_instructions: { uk: "Інструкції MCP", en: "MCP instructions" },
  custom_agents: { uk: "Агенти", en: "Agents" },
  memory_files: { uk: "Файли пам'яті", en: "Memory files" },
  skills: { uk: "Навички", en: "Skills" },
  messages: { uk: "Повідомлення", en: "Messages" },
  autocompact_buffer: { uk: "Резерв стиснення", en: "Compaction reserve" },
  compact_buffer: { uk: "Резерв стиснення", en: "Compaction reserve" },
  free_space: { uk: "Вільно", en: "Free" },
  other: { uk: "Інше", en: "Other" },
};

export interface ContextTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface ClaudeContextsOptions {
  /** The outgoing value of a session changed (null: nothing known any more). */
  onChange: (sessionId: string, context: SessionContext | null) => void;
  /** Stores the learned windows (`ContextWindows.toJSON()`). */
  persistWindows: (value: Array<[string, number]>) => void;
  log: Logger;
  locale?: string;
  now?: () => number;
  timers?: ContextTimers;
}

interface HostValue {
  frame: ContextFrame;
  at: number;
  alive: boolean;
}

interface Entry {
  host: HostValue | null;
  /** undefined: never read; null: read, nothing usable. */
  reading: ContextReading | null | undefined;
  /** What `onChange` last got (undefined: nothing yet). */
  sent: SessionContext | null | undefined;
  /** Time of the last non-null `onChange`. */
  sentAt: number;
  timer: unknown;
}

interface Current {
  value: SessionContext;
  fromHost: boolean;
}

function pctOf(used: number, limit: number): number {
  return Math.min(100, Math.max(0, Math.round((used / limit) * 1000) / 10));
}

function sameFill(a: SessionContext, b: SessionContext): boolean {
  return (
    a.usedTokens === b.usedTokens &&
    a.limitTokens === b.limitTokens &&
    a.approximate === b.approximate
  );
}

export class ClaudeContexts {
  private readonly entries = new Map<string, Entry>();
  private readonly windows = new ContextWindows();
  private locale: string;
  private readonly options: ClaudeContextsOptions;
  private readonly now: () => number;
  private readonly timers: ContextTimers;

  constructor(options: ClaudeContextsOptions) {
    this.options = options;
    this.locale = options.locale ?? "uk";
    this.now = options.now ?? Date.now;
    this.timers = options.timers ?? {
      setTimeout: (fn, ms) => {
        const handle = setTimeout(fn, ms);
        handle.unref?.();
        return handle;
      },
      clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
    };
  }

  setLocale(locale: string): void {
    this.locale = locale;
  }

  /** Cold start: adopts the stored windows (malformed ones are ignored). */
  restore(stored: unknown): void {
    this.windows.restore(stored);
  }

  /** A hosted session's `context` frame; also teaches the model's window. */
  hostReported(sessionId: string, frame: ContextFrame): void {
    const entry = this.touch(sessionId);
    const at = Date.parse(frame.at);
    entry.host = { frame, at: Number.isNaN(at) ? this.now() : at, alive: true };
    const learned = frame.model !== null && this.windows.learn(frame.model, frame.limitTokens);
    if (learned) {
      try {
        this.options.persistWindows(this.windows.toJSON());
      } catch (error) {
        this.options.log.error("context_windows_persist_failed", { name: errorName(error) });
      }
      for (const id of this.entries.keys()) if (id !== sessionId) this.recompute(id);
    }
    this.recompute(sessionId);
  }

  /** The host is gone; its last value stays unless a newer transcript row shows otherwise. */
  hostEnded(sessionId: string): void {
    const entry = this.entries.get(sessionId);
    if (entry === undefined || entry.host === null) return;
    entry.host = { ...entry.host, alive: false };
    this.recompute(sessionId);
  }

  /** The tail of the session's transcript was read: its reading, or null when unusable. */
  transcriptRead(sessionId: string, reading: ContextReading | null): void {
    if (reading === null && !this.entries.has(sessionId)) return;
    const entry = this.touch(sessionId);
    entry.reading = reading;
    this.recompute(sessionId);
  }

  get(sessionId: string): SessionContext | null {
    const entry = this.entries.get(sessionId);
    return entry === undefined ? null : (this.current(entry)?.value ?? null);
  }

  /** The category rows with labels, only while the current value is the host's. */
  detail(sessionId: string): { categories: ContextCategory[] } | null {
    const entry = this.entries.get(sessionId);
    if (entry === undefined || entry.host === null) return null;
    const current = this.current(entry);
    if (current === null || !current.fromHost) return null;
    const lang = this.locale.toLowerCase().startsWith("uk") ? "uk" : "en";
    return {
      categories: entry.host.frame.categories.map((row) => ({
        id: row.id,
        label: LABELS[row.id]?.[lang] ?? LABELS.other?.[lang] ?? row.id,
        tokens: row.tokens,
        kind: row.kind,
      })),
    };
  }

  forget(sessionId: string): void {
    const entry = this.entries.get(sessionId);
    if (entry === undefined) return;
    if (entry.timer !== undefined) this.timers.clearTimeout(entry.timer);
    this.entries.delete(sessionId);
  }

  stop(): void {
    for (const entry of this.entries.values()) {
      if (entry.timer !== undefined) this.timers.clearTimeout(entry.timer);
      entry.timer = undefined;
    }
  }

  // --- internals ----------------------------------------------------------------------------

  private touch(sessionId: string): Entry {
    let entry = this.entries.get(sessionId);
    if (entry === undefined) {
      entry = {
        host: null,
        reading: undefined,
        sent: undefined,
        sentAt: Number.NEGATIVE_INFINITY,
        timer: undefined,
      };
    } else {
      this.entries.delete(sessionId);
    }
    this.entries.set(sessionId, entry);
    while (this.entries.size > CONTEXT_SESSIONS_MAX) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.forget(oldest);
    }
    return entry;
  }

  private estimate(reading: ContextReading): SessionContext | null {
    const limit = this.windows.get(reading.model);
    if (limit === null || reading.usedTokens > limit) return null;
    return {
      usedTokens: reading.usedTokens,
      limitTokens: limit,
      pct: pctOf(reading.usedTokens, limit),
      approximate: true,
      at: reading.at,
    };
  }

  private current(entry: Entry): Current | null {
    const host = entry.host;
    const hostValue: SessionContext | null =
      host === null
        ? null
        : {
            usedTokens: host.frame.usedTokens,
            limitTokens: host.frame.limitTokens,
            pct: pctOf(host.frame.usedTokens, host.frame.limitTokens),
            approximate: false,
            at: host.frame.at,
          };
    const reading = entry.reading ?? null;
    if (hostValue !== null && host !== null) {
      if (host.alive) return { value: hostValue, fromHost: true };
      if (reading !== null && Date.parse(reading.at) > host.at) {
        // Newer than the host value but not estimable: the host value is stale, show nothing.
        const estimated = this.estimate(reading);
        return estimated === null ? null : { value: estimated, fromHost: false };
      }
      return { value: hostValue, fromHost: true };
    }
    if (reading === null) return null;
    const estimated = this.estimate(reading);
    return estimated === null ? null : { value: estimated, fromHost: false };
  }

  /** Re-derives the session's value and sends it, now or after the 10 s spacing. */
  private recompute(sessionId: string): void {
    const entry = this.entries.get(sessionId);
    if (entry === undefined) return;
    const next = this.current(entry)?.value ?? null;
    if (next === null) {
      if (entry.timer !== undefined) {
        this.timers.clearTimeout(entry.timer);
        entry.timer = undefined;
      }
      if (entry.sent !== undefined && entry.sent !== null) this.send(sessionId, entry, null);
      return;
    }
    if (entry.sent !== undefined && entry.sent !== null && sameFill(entry.sent, next)) {
      if (entry.timer !== undefined) {
        this.timers.clearTimeout(entry.timer);
        entry.timer = undefined;
      }
      return;
    }
    if (entry.timer !== undefined) return; // the trailing update takes the latest value
    const wait = entry.sentAt + PROVIDER_V2_LIMITS.contextMinIntervalMs + MARGIN_MS - this.now();
    if (wait > 0) {
      entry.timer = this.timers.setTimeout(() => {
        entry.timer = undefined;
        this.recompute(sessionId);
      }, wait);
      return;
    }
    this.send(sessionId, entry, next);
  }

  private send(sessionId: string, entry: Entry, value: SessionContext | null): void {
    entry.sent = value;
    if (value !== null) entry.sentAt = this.now();
    try {
      this.options.onChange(sessionId, value);
    } catch (error) {
      this.options.log.error("context_change_failed", { name: errorName(error) });
    }
  }
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "unknown";
}
