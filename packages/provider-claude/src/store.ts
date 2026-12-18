/**
 * The Claude plugin's private session store (FB-49 P4b-2b): the sessions the reducer works on,
 * as plugin-side copies of the persisted fields. The core's roster holds its own copies, fed by
 * `session.batch`; neither sees the other's objects.
 *
 * Pruning mirrors the core's sweep rule (a not-live session whose `lastActivityAt` is older than
 * `historyMs` leaves memory), applied lazily on every read, so a session the core pruned is never
 * "known" to the plugin: its next signal re-creates it with a full first item.
 */
import type { SessionRecord } from "@agent-hub/core/internal/store/sessions";

/** `historyDays` default (the core's `DEFAULT_HISTORY_MS`): 90 days. */
export const DEFAULT_HISTORY_MS = 90 * 24 * 3_600_000;

export interface StoreEntry {
  record: SessionRecord;
}

/** The entries one signal touched (insertion order is the emit order). */
export type TouchedSessions<E extends StoreEntry = StoreEntry> = Map<string, E>;

export class ClaudeStore<E extends StoreEntry> {
  private readonly entries = new Map<string, E>();
  private readonly historyMs: number;
  private readonly onDrop: (sessionId: string) => void;
  /** The latest wall time a signal or a load saw. */
  private now = 0;

  constructor(options: { historyMs?: number; onDrop?: (sessionId: string) => void } = {}) {
    this.historyMs = options.historyMs ?? DEFAULT_HISTORY_MS;
    this.onDrop = options.onDrop ?? (() => {});
  }

  /** Moves the clock the lazy prune reads. */
  at(now: number): void {
    this.now = now;
  }

  private pruned(entry: E): boolean {
    const { record } = entry;
    return !record.live && record.lastActivityAt < this.now - this.historyMs;
  }

  get(sessionId: string): E | undefined {
    const entry = this.entries.get(sessionId);
    if (entry === undefined) return undefined;
    if (this.pruned(entry)) {
      this.drop(sessionId);
      return undefined;
    }
    return entry;
  }

  *all(): IterableIterator<E> {
    for (const [sessionId, entry] of this.entries) {
      if (this.pruned(entry)) {
        this.drop(sessionId);
        continue;
      }
      yield entry;
    }
  }

  /** Throws when the id exists (the reducer only adds sessions it has not stored). */
  add(entry: E): void {
    const { sessionId } = entry.record;
    if (this.entries.has(sessionId)) throw new Error("session_exists");
    this.entries.set(sessionId, entry);
  }

  touch(entry: E, touched: TouchedSessions<E>, now: number): void {
    this.now = now;
    touched.set(entry.record.sessionId, entry);
  }

  /** Drops every session whose project is not in `registered` (its rows went with the project). */
  keepProjects(registered: ReadonlySet<string>): void {
    for (const [sessionId, entry] of this.entries) {
      if (!registered.has(entry.record.projectId)) this.drop(sessionId);
    }
  }

  get size(): number {
    return this.entries.size;
  }

  private drop(sessionId: string): void {
    this.entries.delete(sessionId);
    this.onDrop(sessionId);
  }
}
