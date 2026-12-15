/**
 * Live conversation streaming (R1, AD-38): for each session at least one event socket has
 * subscribed to, the hub keeps an in-memory cursor `{knownCount, lastUuid, lastBlocks}` and
 * sends the items written after it in unsequenced `op: "conversation"` frames, straight to the
 * subscribed sockets (never through the event bus or its ring buffer).
 *
 * Reads are triggered by a hook of the session (`notify`), by a change of its validated
 * `transcript_path` (fs.watch), and by a safety poll (at most one read per
 * `safetyPollMs` without another trigger). Triggers are debounced (`debounceMs`, 300 ms;
 * 1000 ms once a read took more than 200 ms, OQ-E02-3). Reads of one session never overlap;
 * at most 4 sessions are read at once. Live reads start at `offset: knownCount - 1` (the
 * anchor message); when the anchor's uuid moved (compaction, rewrite) the hub re-reads the
 * whole transcript and sends `reset: true`.
 *
 * A subscribe is acknowledged at once (`subscription active`), then gets every item after its
 * `after` (from one full read, shared with the other subscribers' update), or `reset: true`
 * when `after` is unknown or the catch-up exceeds 500 items or 512 KiB. Frames carry at most
 * 256 KiB of serialized items each. The cursor, the watcher and the timers of a session are
 * dropped `dropAfterMs` (60 s) after its last subscriber leaves.
 *
 * Content lives only in the frames sent; `transcript_path` stays in this object's memory.
 * Logs carry ids, counts, durations and codes only.
 */
import { type FSWatcher, watch as fsWatch } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, normalize, sep } from "node:path";
import type { ConversationFrame, ConversationItem, SubscriptionFrame } from "@agent-hub/contract";
import type { Logger } from "../log.ts";
import {
  type ConversationService,
  type LocatedSession,
  SessionNotFound,
  TranscriptUnavailable,
} from "./conversation.ts";
import { type ConversationReader, flatItems, type MappedMessage } from "./transcript.ts";

/** Defaults (arch-epic Config additions and AD-38). */
export const CONVERSATION_DEFAULTS = {
  debounceMs: 300,
  safetyPollMs: 5000,
  /** OQ-E02-3: a read slower than this switches the session to `slowDebounceMs`. */
  slowReadMs: 200,
  slowDebounceMs: 1000,
  dropAfterMs: 60_000,
  maxConcurrentReads: 4,
  /** Per frame, serialized items. */
  frameBytes: 256 * 1024,
  /** A catch-up or update above either bound is sent as `reset: true` instead. */
  catchUpBytes: 512 * 1024,
  catchUpItems: 500,
  /** Remembered `transcript_path`s (sessions seen in hooks, not yet subscribed). */
  pathMemory: 512,
} as const;

export type SubscribeOutcome = "active" | "refused" | "superseded";

/** One event socket, as the hub sees it. */
export interface ConversationSubscriber {
  /** Sends one frame; false when the socket is no longer usable (the hub drops it). */
  send(frame: ConversationFrame | SubscriptionFrame): boolean;
}

export interface WatchHandle {
  /** True once closed (a rename or error closes it); `arm` then watches again. */
  readonly closed: boolean;
  close(): void;
}

export type WatchFile = (path: string, onChange: () => void) => WatchHandle;

/**
 * `fs.watch` on the transcript file. A `rename` (the file was moved or replaced) triggers a
 * read and closes the handle; an error closes it. The next hook re-arms a closed handle.
 */
export const watchTranscriptFile: WatchFile = (path, onChange) => {
  const watcher: FSWatcher = fsWatch(path, { persistent: false });
  const handle = { closed: false, close: () => {} };
  handle.close = () => {
    if (handle.closed) return;
    handle.closed = true;
    watcher.close();
  };
  watcher.on("change", (eventType) => {
    onChange();
    if (eventType === "rename") handle.close();
  });
  watcher.on("error", () => handle.close());
  return handle;
};

/** Claude Code's transcript root: `$CLAUDE_CONFIG_DIR/projects`, else `~/.claude/projects`. */
export function defaultTranscriptRoot(env: NodeJS.ProcessEnv = process.env): string {
  const config = env.CLAUDE_CONFIG_DIR;
  return join(config && isAbsolute(config) ? config : join(homedir(), ".claude"), "projects");
}

/**
 * A hook's `transcript_path` when it can be watched: absolute, normalized, named
 * `<sessionId>.jsonl` and under `root`. Anything else is ignored (the safety poll still runs).
 */
export function validTranscriptPath(
  path: string | null | undefined,
  sessionId: string,
  root: string,
): string | null {
  if (typeof path !== "string" || !isAbsolute(path) || normalize(path) !== path) return null;
  if (basename(path) !== `${sessionId}.jsonl`) return null;
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
  return path.startsWith(prefix) ? path : null;
}

export interface ConversationHubOptions {
  service: Pick<ConversationService, "locate">;
  reader: ConversationReader;
  /**
   * Whether the project is still registered; checked before every read, so a session whose
   * project was removed is never read again (C5). Default: always.
   */
  projectRegistered?: (projectId: string) => boolean;
  debounceMs?: number;
  safetyPollMs?: number;
  slowReadMs?: number;
  slowDebounceMs?: number;
  dropAfterMs?: number;
  maxConcurrentReads?: number;
  transcriptRoot?: string;
  watchFile?: WatchFile;
  /** Monotonic ms for read durations. */
  monotonic?: () => number;
  log?: Logger;
}

interface Cursor {
  knownCount: number;
  lastUuid: string | null;
  lastBlocks: number;
  headItemId: string | null;
}

interface Subscription {
  /** Waiting for its catch-up (from the next full read). */
  pending: boolean;
  after: string | null;
}

interface Watch {
  sessionId: string;
  located: LocatedSession;
  subs: Map<ConversationSubscriber, Subscription>;
  cursor: Cursor | null;
  transcriptPath: string | null;
  watcher: WatchHandle | null;
  timer: NodeJS.Timeout | null;
  poll: NodeJS.Timeout | null;
  dropTimer: NodeJS.Timeout | null;
  reading: boolean;
  again: boolean;
  /** A read other than the safety read ran since the last poll tick. */
  readSinceTick: boolean;
  /** The next read is the safety poll's (it does not count as `readSinceTick`). */
  safetyDue: boolean;
  /** The last read took longer than `slowReadMs` (OQ-E02-3 fallback). */
  slow: boolean;
  disposed: boolean;
}

/** Splits `items` into frames of at most `maxBytes` serialized items (one item at least). */
export function chunkItems(items: readonly ConversationItem[], maxBytes: number) {
  const chunks: ConversationItem[][] = [];
  let current: ConversationItem[] = [];
  let bytes = 0;
  for (const item of items) {
    const size = Buffer.byteLength(JSON.stringify(item), "utf8") + 1;
    if (current.length > 0 && bytes + size > maxBytes) {
      chunks.push(current);
      current = [];
      bytes = 0;
    }
    current.push(item);
    bytes += size;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

export class ConversationHub {
  private readonly options: ConversationHubOptions;
  private readonly watches = new Map<string, Watch>();
  /** Last valid `transcript_path` per session from hooks (memory only, bounded). */
  private readonly paths = new Map<string, string>();
  /** Current subscribe intent per (subscriber, session); an unsubscribe or close clears it. */
  private readonly intents = new WeakMap<ConversationSubscriber, Map<string, number>>();
  private intentSeq = 0;
  private activeReads = 0;
  private readonly readQueue: Array<() => void> = [];
  private stopped = false;
  private readonly transcriptRoot: string;

  constructor(options: ConversationHubOptions) {
    this.options = options;
    this.transcriptRoot = options.transcriptRoot ?? defaultTranscriptRoot();
  }

  private get debounceMs(): number {
    return this.options.debounceMs ?? CONVERSATION_DEFAULTS.debounceMs;
  }

  private get safetyPollMs(): number {
    return this.options.safetyPollMs ?? CONVERSATION_DEFAULTS.safetyPollMs;
  }

  /**
   * Starts live items for one session on one socket and acknowledges it (`active`, or
   * `refused` with `session_not_found` / `transcript_unavailable`). A repeated subscribe of
   * the same socket and session replaces the previous one (resubscribe after reconnect).
   * Resolves `active`, `refused`, or `superseded` when a later subscribe or unsubscribe of the
   * same socket and session (or its close) came first: nothing was registered or sent.
   */
  async subscribe(
    sessionId: string,
    subscriber: ConversationSubscriber,
    after: string | null,
  ): Promise<SubscribeOutcome> {
    if (this.stopped) return "superseded";
    const token = this.intend(subscriber, sessionId);
    // Located on every subscribe, also while a watch exists: the project may be gone.
    let located: LocatedSession;
    try {
      located = await this.options.service.locate(sessionId);
    } catch (error) {
      if (!this.isCurrent(subscriber, sessionId, token)) return "superseded";
      this.forget(subscriber, sessionId);
      const reason =
        error instanceof SessionNotFound
          ? "session_not_found"
          : error instanceof TranscriptUnavailable
            ? "transcript_unavailable"
            : "internal";
      subscriber.send({ op: "subscription", sessionId, status: "refused", reason });
      return "refused";
    }
    if (this.stopped || !this.isCurrent(subscriber, sessionId, token)) return "superseded";
    const watch = this.watchOf(sessionId, located);
    watch.located = located;
    watch.subs.set(subscriber, { pending: true, after });
    if (!subscriber.send({ op: "subscription", sessionId, status: "active" })) {
      this.drop(watch, subscriber);
      return "refused";
    }
    this.activate(watch);
    this.trigger(watch, true);
    this.options.log?.info("conversation_subscribed", {
      sessionId,
      subscribers: watch.subs.size,
    });
    return "active";
  }

  /** Ends one session's subscription of one socket and acknowledges it (`ended`). */
  unsubscribe(sessionId: string, subscriber: ConversationSubscriber): void {
    this.forget(subscriber, sessionId);
    const watch = this.watches.get(sessionId);
    if (watch) this.drop(watch, subscriber);
    subscriber.send({ op: "subscription", sessionId, status: "ended" });
  }

  /** The socket closed: every subscription it held ends, without frames. */
  release(subscriber: ConversationSubscriber): void {
    this.intents.delete(subscriber);
    for (const watch of [...this.watches.values()]) this.drop(watch, subscriber);
  }

  /**
   * A hook of `sessionId` was admitted: remember its `transcript_path` (when valid), watch it
   * while the session is subscribed, and schedule a debounced read.
   */
  notify(sessionId: string, transcriptPath?: string | null): void {
    if (this.stopped) return;
    const path = validTranscriptPath(transcriptPath, sessionId, this.transcriptRoot);
    if (path !== null) this.remember(sessionId, path);
    const watch = this.watches.get(sessionId);
    if (!watch || watch.disposed || watch.subs.size === 0) return;
    if (path !== null) this.arm(watch, path);
    this.trigger(watch, false);
  }

  /** Stops every timer and watcher; later calls do nothing. */
  stop(): void {
    this.stopped = true;
    for (const watch of [...this.watches.values()]) this.dispose(watch);
    for (const resolve of this.readQueue.splice(0)) resolve();
  }

  /** Sessions with a cursor in memory (tests and diagnostics). */
  cursorSessions(): string[] {
    return [...this.watches.values()].filter((w) => w.cursor !== null).map((w) => w.sessionId);
  }

  /** Subscribed sessions (at least one socket). */
  subscribedSessions(): string[] {
    return [...this.watches.values()].filter((w) => w.subs.size > 0).map((w) => w.sessionId);
  }

  /** Whether a transcript watcher is armed for the session. */
  isWatching(sessionId: string): boolean {
    return this.watches.get(sessionId)?.watcher != null;
  }

  private intend(subscriber: ConversationSubscriber, sessionId: string): number {
    let map = this.intents.get(subscriber);
    if (!map) {
      map = new Map();
      this.intents.set(subscriber, map);
    }
    this.intentSeq += 1;
    map.set(sessionId, this.intentSeq);
    return this.intentSeq;
  }

  private isCurrent(subscriber: ConversationSubscriber, sessionId: string, token: number) {
    return this.intents.get(subscriber)?.get(sessionId) === token;
  }

  private forget(subscriber: ConversationSubscriber, sessionId: string): void {
    this.intents.get(subscriber)?.delete(sessionId);
  }

  private remember(sessionId: string, path: string): void {
    this.paths.delete(sessionId);
    this.paths.set(sessionId, path);
    while (this.paths.size > CONVERSATION_DEFAULTS.pathMemory) {
      const oldest = this.paths.keys().next().value;
      if (oldest === undefined) break;
      this.paths.delete(oldest);
    }
  }

  private watchOf(sessionId: string, located: LocatedSession): Watch {
    const existing = this.watches.get(sessionId);
    if (existing && !existing.disposed) return existing;
    const watch: Watch = {
      sessionId,
      located,
      subs: new Map(),
      cursor: null,
      transcriptPath: null,
      watcher: null,
      timer: null,
      poll: null,
      dropTimer: null,
      reading: false,
      again: false,
      readSinceTick: false,
      safetyDue: false,
      slow: false,
      disposed: false,
    };
    this.watches.set(sessionId, watch);
    return watch;
  }

  /** A subscriber is present: cancel a pending drop, start the safety poll and the watcher. */
  private activate(watch: Watch): void {
    if (watch.dropTimer) {
      clearTimeout(watch.dropTimer);
      watch.dropTimer = null;
    }
    if (!watch.poll) {
      watch.readSinceTick = false;
      watch.poll = setInterval(() => this.tick(watch), this.safetyPollMs);
      watch.poll.unref?.();
    }
    const path = this.paths.get(watch.sessionId);
    if (path !== undefined) this.arm(watch, path);
  }

  /** Safety poll: one read when nothing else read the session since the last tick. */
  private tick(watch: Watch): void {
    if (watch.disposed || watch.subs.size === 0) return;
    const readMeanwhile = watch.readSinceTick || watch.reading || watch.timer !== null;
    watch.readSinceTick = false;
    if (readMeanwhile) return;
    watch.safetyDue = true;
    this.trigger(watch, true);
  }

  private arm(watch: Watch, path: string): void {
    if (watch.watcher && !watch.watcher.closed && watch.transcriptPath === path) return;
    watch.watcher?.close();
    watch.watcher = null;
    watch.transcriptPath = path;
    try {
      const watchFile = this.options.watchFile ?? watchTranscriptFile;
      watch.watcher = watchFile(path, () => this.trigger(watch, false));
    } catch (error) {
      this.options.log?.debug("conversation_watch_failed", {
        sessionId: watch.sessionId,
        code: String((error as NodeJS.ErrnoException | null)?.code ?? "unknown"),
      });
    }
  }

  private drop(watch: Watch, subscriber: ConversationSubscriber): void {
    if (!watch.subs.delete(subscriber)) return;
    if (watch.subs.size > 0 || watch.disposed) return;
    if (watch.poll) clearInterval(watch.poll);
    watch.poll = null;
    if (watch.timer) clearTimeout(watch.timer);
    watch.timer = null;
    watch.dropTimer = setTimeout(
      () => this.dispose(watch),
      this.options.dropAfterMs ?? CONVERSATION_DEFAULTS.dropAfterMs,
    );
    watch.dropTimer.unref?.();
  }

  /** The session's project is no longer registered: end every subscription, read nothing. */
  private end(watch: Watch): void {
    const subscribers = [...watch.subs.keys()];
    this.options.log?.info("conversation_ended", {
      sessionId: watch.sessionId,
      subscribers: subscribers.length,
    });
    for (const subscriber of subscribers) {
      this.forget(subscriber, watch.sessionId);
      subscriber.send({ op: "subscription", sessionId: watch.sessionId, status: "ended" });
    }
    this.dispose(watch);
  }

  private dispose(watch: Watch): void {
    watch.disposed = true;
    if (watch.poll) clearInterval(watch.poll);
    if (watch.timer) clearTimeout(watch.timer);
    if (watch.dropTimer) clearTimeout(watch.dropTimer);
    watch.poll = null;
    watch.timer = null;
    watch.dropTimer = null;
    watch.watcher?.close();
    watch.watcher = null;
    watch.transcriptPath = null;
    watch.cursor = null;
    watch.subs.clear();
    if (this.watches.get(watch.sessionId) === watch) this.watches.delete(watch.sessionId);
    this.options.log?.debug("conversation_cursor_dropped", { sessionId: watch.sessionId });
  }

  /**
   * FB-72: tells every active subscriber of the session to reload its page (`reset`): a record
   * the hub keeps itself (an effort switch) joined the conversation, and the live stream, which
   * follows the transcript only, cannot place it.
   */
  reload(sessionId: string): void {
    const watch = this.watches.get(sessionId);
    if (!watch || watch.disposed) return;
    for (const [subscriber, sub] of [...watch.subs.entries()]) {
      if (!sub.pending) this.sendReset(watch, subscriber, watch.cursor?.headItemId ?? null);
    }
  }

  /** Schedules one read: debounced, or at once (`immediate`) for catch-ups and polls. */
  private trigger(watch: Watch, immediate: boolean): void {
    if (this.stopped || watch.disposed || watch.subs.size === 0) return;
    if (watch.reading) {
      watch.again = true;
      return;
    }
    if (watch.timer) {
      if (!immediate) return;
      clearTimeout(watch.timer);
    }
    const delay = immediate
      ? 0
      : watch.slow
        ? (this.options.slowDebounceMs ?? CONVERSATION_DEFAULTS.slowDebounceMs)
        : this.debounceMs;
    watch.timer = setTimeout(() => {
      watch.timer = null;
      void this.pump(watch);
    }, delay);
  }

  private async pump(watch: Watch): Promise<void> {
    if (this.stopped || watch.disposed || watch.subs.size === 0) return;
    if (watch.reading) {
      watch.again = true;
      return;
    }
    if (!(this.options.projectRegistered?.(watch.located.projectId) ?? true)) {
      this.end(watch);
      return;
    }
    watch.reading = true;
    if (watch.safetyDue) watch.safetyDue = false;
    else watch.readSinceTick = true;
    await this.acquire();
    try {
      if (!this.stopped && !watch.disposed) await this.readOnce(watch);
    } catch (error) {
      this.options.log?.warn("conversation_read_failed", {
        sessionId: watch.sessionId,
        name: error instanceof Error ? error.name : "unknown",
      });
    } finally {
      this.releaseSlot();
      watch.reading = false;
    }
    if (watch.again) {
      watch.again = false;
      const pending = [...watch.subs.values()].some((sub) => sub.pending);
      this.trigger(watch, pending);
    }
  }

  private acquire(): Promise<void> {
    const max = this.options.maxConcurrentReads ?? CONVERSATION_DEFAULTS.maxConcurrentReads;
    if (this.activeReads < max) {
      this.activeReads += 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => this.readQueue.push(resolve));
  }

  private releaseSlot(): void {
    const next = this.readQueue.shift();
    if (next) next();
    else this.activeReads = Math.max(0, this.activeReads - 1);
  }

  private async timedRead(watch: Watch, offset: number): Promise<MappedMessage[]> {
    const clock = this.options.monotonic ?? performance.now.bind(performance);
    const started = clock();
    const messages = await this.options.reader.read(
      watch.sessionId,
      watch.located.dir,
      offset > 0 ? { offset } : {},
    );
    const ms = clock() - started;
    const slow = ms > (this.options.slowReadMs ?? CONVERSATION_DEFAULTS.slowReadMs);
    if (slow !== watch.slow) {
      this.options.log?.info("conversation_read_mode", {
        sessionId: watch.sessionId,
        slow,
        ms: Math.round(ms),
      });
    }
    watch.slow = slow;
    this.options.log?.debug("conversation_read", {
      sessionId: watch.sessionId,
      offset,
      messages: messages.length,
      ms: Math.round(ms),
    });
    return messages;
  }

  /** One read: the update for active subscribers and the catch-ups of pending ones. */
  private async readOnce(watch: Watch): Promise<void> {
    const pending = [...watch.subs.entries()].filter(([, sub]) => sub.pending);
    const cursor = watch.cursor;
    let offset = cursor !== null && pending.length === 0 ? Math.max(0, cursor.knownCount - 1) : 0;
    let messages = await this.timedRead(watch, offset);
    if (offset > 0 && messages[0]?.uuid !== cursor?.lastUuid) {
      // The anchor moved (rewrite or compaction): read everything again.
      offset = 0;
      messages = await this.timedRead(watch, 0);
    }
    if (watch.disposed) return;

    let reset = false;
    let fresh: ConversationItem[] = [];
    if (cursor !== null) {
      if (cursor.knownCount === 0) {
        fresh = flatItems(messages);
      } else {
        const anchorIndex = cursor.knownCount - 1 - offset;
        const anchor = messages[anchorIndex];
        if (!anchor || anchor.uuid !== cursor.lastUuid) {
          reset = true;
        } else {
          fresh = [
            ...anchor.items.slice(cursor.lastBlocks),
            ...flatItems(messages.slice(anchorIndex + 1)),
          ];
        }
      }
    }
    const window = flatItems(messages);
    const last = messages.at(-1);
    const headItemId = window.at(-1)?.itemId ?? (offset > 0 ? (cursor?.headItemId ?? null) : null);
    watch.cursor = {
      knownCount: offset + messages.length,
      lastUuid: last?.uuid ?? null,
      lastBlocks: last?.blocks ?? 0,
      headItemId,
    };

    for (const [subscriber, sub] of [...watch.subs.entries()]) {
      if (sub.pending) continue;
      if (reset) this.sendReset(watch, subscriber, headItemId);
      else if (fresh.length > 0) this.sendItems(watch, subscriber, fresh, headItemId);
    }
    if (reset) {
      this.options.log?.info("conversation_reset", { sessionId: watch.sessionId });
    }
    // Pending subscriptions only exist on full reads (offset 0): `window` is everything.
    for (const [subscriber, sub] of pending) {
      if (watch.subs.get(subscriber) !== sub) continue;
      sub.pending = false;
      if (sub.after === null) {
        if (window.length > 0) this.sendItems(watch, subscriber, window, headItemId);
        continue;
      }
      const index = window.findIndex((item) => item.itemId === sub.after);
      if (index < 0) this.sendReset(watch, subscriber, headItemId);
      else if (index < window.length - 1) {
        this.sendItems(watch, subscriber, window.slice(index + 1), headItemId);
      }
    }
  }

  private sendReset(
    watch: Watch,
    subscriber: ConversationSubscriber,
    headItemId: string | null,
  ): void {
    const ok = subscriber.send({
      op: "conversation",
      sessionId: watch.sessionId,
      items: [],
      headItemId,
      reset: true,
    });
    if (!ok) this.drop(watch, subscriber);
  }

  private sendItems(
    watch: Watch,
    subscriber: ConversationSubscriber,
    items: readonly ConversationItem[],
    headItemId: string | null,
  ): void {
    const total = items.reduce(
      (sum, item) => sum + Buffer.byteLength(JSON.stringify(item), "utf8") + 1,
      0,
    );
    if (
      items.length > CONVERSATION_DEFAULTS.catchUpItems ||
      total > CONVERSATION_DEFAULTS.catchUpBytes
    ) {
      this.sendReset(watch, subscriber, headItemId);
      return;
    }
    for (const chunk of chunkItems(items, CONVERSATION_DEFAULTS.frameBytes)) {
      const ok = subscriber.send({
        op: "conversation",
        sessionId: watch.sessionId,
        items: chunk,
        headItemId,
        reset: false,
      });
      if (!ok) {
        this.drop(watch, subscriber);
        return;
      }
    }
  }
}
