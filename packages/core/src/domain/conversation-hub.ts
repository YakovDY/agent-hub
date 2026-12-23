/**
 * Live conversation streaming (R1, AD-38; FB-49 P5): for each session at least one event socket
 * has subscribed to, the hub keeps one head per subscription (the last itemId that socket has)
 * and sends the items written after it in unsequenced `op: "conversation"` frames, straight to
 * the subscribed sockets (never through the event bus or its ring buffer). The hub is
 * provider-generic: it reads through `ConversationService.pageAfter` (the provider's
 * `conversation.page{after}`) and holds no transcript path, SDK offset or file watcher.
 *
 * Reads are triggered by the provider's `conversation.changed` nudge (`changed`, which a hook, a
 * file change or the provider's own poll cause) and by a safety poll in the core (at most one
 * read per `safetyPollMs` without another trigger). While a session has subscribers the hub
 * tells the provider so (`watchNote(sessionId, true)`, `false` when the last one leaves).
 * Triggers are debounced (`debounceMs`, 300 ms; 1000 ms once a read took more than 200 ms,
 * OQ-E02-3). Reads of one session never overlap; at most 4 sessions are read at once. A read
 * asks for the items after each distinct head; an anchor the provider no longer knows
 * (compaction, rewrite) answers `reset`, which the hub forwards as `reset: true`.
 *
 * A subscribe is acknowledged at once (`subscription active`), then gets every item after its
 * `after`, or `reset: true` when `after` is unknown or the catch-up exceeds 500 items or
 * 512 KiB. Frames carry at most 256 KiB of serialized items each. The state, the timers and
 * the provider's watch of a session are dropped `dropAfterMs` (60 s) after its last subscriber
 * leaves (the watch note goes `off` at once).
 *
 * Content lives only in the frames sent. Logs carry ids, counts, durations and codes only.
 */
import type {
  ConversationFrame,
  ConversationItem,
  ConversationPage,
  SubscriptionFrame,
} from "@agent-hub/contract";
import type { Logger } from "../log.ts";
import {
  type ConversationService,
  type LocatedSession,
  SessionNotFound,
  TranscriptMissing,
  TranscriptUnavailable,
} from "./conversation.ts";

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
} as const;

export type SubscribeOutcome = "active" | "refused" | "superseded";

/** One event socket, as the hub sees it. */
export interface ConversationSubscriber {
  /** Sends one frame; false when the socket is no longer usable (the hub drops it). */
  send(frame: ConversationFrame | SubscriptionFrame): boolean;
}

export interface ConversationHubOptions {
  service: Pick<ConversationService, "locate" | "pageAfter">;
  /** Tells the session's provider to start or stop nudging (`conversation.watch`). */
  watchNote?: (sessionId: string, on: boolean) => void;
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
  /** Monotonic ms for read durations. */
  monotonic?: () => number;
  log?: Logger;
}

interface Subscription {
  /** Waiting for its catch-up (no read since it subscribed). */
  pending: boolean;
  /** The last itemId this subscriber has (its `after` until the first read); null = nothing. */
  head: string | null;
}

interface Watch {
  sessionId: string;
  located: LocatedSession;
  subs: Map<ConversationSubscriber, Subscription>;
  /** A read completed since the watch was created (diagnostics). */
  primed: boolean;
  /** The provider was told to watch (`watchNote(.., true)`). */
  watching: boolean;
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
  /** Current subscribe intent per (subscriber, session); an unsubscribe or close clears it. */
  private readonly intents = new WeakMap<ConversationSubscriber, Map<string, number>>();
  private intentSeq = 0;
  private activeReads = 0;
  private readonly readQueue: Array<() => void> = [];
  private stopped = false;

  constructor(options: ConversationHubOptions) {
    this.options = options;
  }

  private get debounceMs(): number {
    return this.options.debounceMs ?? CONVERSATION_DEFAULTS.debounceMs;
  }

  private get safetyPollMs(): number {
    return this.options.safetyPollMs ?? CONVERSATION_DEFAULTS.safetyPollMs;
  }

  /**
   * Starts live items for one session on one socket and acknowledges it (`active`, or
   * `refused` with `session_not_found` / `transcript_unavailable`; FB-113: a session found to
   * have no transcript is refused with `transcript_missing` after its first read). A repeated subscribe of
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
    watch.subs.set(subscriber, { pending: true, head: after });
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
   * The provider says `sessionId`'s conversation changed (`conversation.changed`): schedules a
   * debounced read while the session is subscribed. Subagent traces are not streamed.
   */
  changed(sessionId: string, info?: { agentId?: string; reset?: boolean }): void {
    if (this.stopped || info?.agentId !== undefined) return;
    const watch = this.watches.get(sessionId);
    if (!watch || watch.disposed || watch.subs.size === 0) return;
    // The provider says the conversation was rewritten: clients reload now; the read follows.
    if (info?.reset === true) this.reload(sessionId);
    this.trigger(watch, false);
  }

  /**
   * A provider came back (its worker restarted): the `conversation.watch` notes it lost are
   * sent again for every watched session `of` selects. A repeated `on` is harmless.
   */
  rewatch(of: (sessionId: string) => boolean): void {
    if (this.stopped) return;
    for (const watch of this.watches.values()) {
      if (!watch.watching || watch.disposed || !of(watch.sessionId)) continue;
      try {
        this.options.watchNote?.(watch.sessionId, true);
      } catch {
        // a nudge only
      }
    }
  }

  /** Stops every timer and watcher; later calls do nothing. */
  stop(): void {
    this.stopped = true;
    for (const watch of [...this.watches.values()]) this.dispose(watch);
    for (const resolve of this.readQueue.splice(0)) resolve();
  }

  /** Sessions with a cursor in memory (tests and diagnostics). */
  cursorSessions(): string[] {
    return [...this.watches.values()].filter((w) => w.primed).map((w) => w.sessionId);
  }

  /** Subscribed sessions (at least one socket). */
  subscribedSessions(): string[] {
    return [...this.watches.values()].filter((w) => w.subs.size > 0).map((w) => w.sessionId);
  }

  /** Whether the provider was told to watch the session. */
  isWatching(sessionId: string): boolean {
    return this.watches.get(sessionId)?.watching === true;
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

  private watchOf(sessionId: string, located: LocatedSession): Watch {
    const existing = this.watches.get(sessionId);
    if (existing && !existing.disposed) return existing;
    const watch: Watch = {
      sessionId,
      located,
      subs: new Map(),
      primed: false,
      watching: false,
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
    this.setWatching(watch, true);
  }

  private setWatching(watch: Watch, on: boolean): void {
    if (watch.watching === on) return;
    watch.watching = on;
    try {
      this.options.watchNote?.(watch.sessionId, on);
    } catch {
      // a note is a nudge only: the safety poll covers a lost one
    }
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

  private drop(watch: Watch, subscriber: ConversationSubscriber): void {
    if (!watch.subs.delete(subscriber)) return;
    if (watch.subs.size > 0 || watch.disposed) return;
    if (watch.poll) clearInterval(watch.poll);
    watch.poll = null;
    if (watch.timer) clearTimeout(watch.timer);
    watch.timer = null;
    this.setWatching(watch, false);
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

  /** Ends every subscription of a session with `refused`. */
  private refuse(watch: Watch, reason: string): void {
    if (watch.disposed) return;
    for (const subscriber of [...watch.subs.keys()]) {
      this.forget(subscriber, watch.sessionId);
      subscriber.send({
        op: "subscription",
        sessionId: watch.sessionId,
        status: "refused",
        reason,
      });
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
    this.setWatching(watch, false);
    watch.primed = false;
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
      if (!sub.pending) this.sendReset(watch, subscriber, sub.head);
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
      // FB-113: nothing will ever come: say so instead of a stream that stays silent.
      if (error instanceof TranscriptMissing) this.refuse(watch, "transcript_missing");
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

  private async timedRead(watch: Watch, after: string | null): Promise<ConversationPage> {
    const clock = this.options.monotonic ?? performance.now.bind(performance);
    const started = clock();
    const page = await this.options.service.pageAfter(
      watch.sessionId,
      after,
      CONVERSATION_DEFAULTS.catchUpItems,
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
      items: page.items.length,
      reset: page.reset === true,
      ms: Math.round(ms),
    });
    return page;
  }

  /** One read round: one `page{after}` per distinct head among the subscriptions. */
  private async readOnce(watch: Watch): Promise<void> {
    const groups = new Map<string | null, Array<[ConversationSubscriber, Subscription]>>();
    for (const entry of watch.subs.entries()) {
      const group = groups.get(entry[1].head);
      if (group) group.push(entry);
      else groups.set(entry[1].head, [entry]);
    }
    for (const [head, members] of groups) {
      const page = await this.timedRead(watch, head);
      if (watch.disposed) return;
      watch.primed = true;
      // No anchor and more than one page of history: the client reloads (catch-up bound).
      const tooMuch = head === null && page.olderCursor !== null;
      // A page whose last item is not its head left a gap (more arrived than it carried).
      const gap =
        page.items.length > 0 &&
        page.headItemId !== null &&
        page.items[page.items.length - 1]?.itemId !== page.headItemId;
      const reset = page.reset === true || tooMuch || gap;
      for (const [subscriber, sub] of members) {
        if (watch.subs.get(subscriber) !== sub) continue;
        sub.pending = false;
        if (page.headItemId !== null) sub.head = page.headItemId;
        if (reset) this.sendReset(watch, subscriber, page.headItemId);
        else if (page.items.length > 0)
          this.sendItems(watch, subscriber, page.items, page.headItemId);
      }
      if (reset) this.options.log?.info("conversation_reset", { sessionId: watch.sessionId });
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
