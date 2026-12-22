import type {
  ClientFrame,
  ConversationItem,
  ConversationPage,
  ConversationStreamFrame,
  ReadyFrame,
  ResyncFrame,
} from "@agent-hub/contract";
import { callAll } from "./listeners.ts";

/** What the store needs from the event socket (`EventSocket` implements it). */
export interface ConversationSocket {
  send(frame: ClientFrame): boolean;
  onConversation(listener: (frame: ConversationStreamFrame) => void): () => void;
  onControl(listener: (frame: ReadyFrame | ResyncFrame) => void): () => void;
}

/** `E` is what a failed read becomes; without `describeError` it is the thrown error itself. */
export interface ConversationDeps<E = unknown> {
  sessionId: string;
  /** Set for a subagent trace (read-only, not streamed). */
  agentId?: string | null;
  /** Reads one page: `before` = an `olderCursor`, null = the newest page. */
  loadPage(before: string | null, limit?: number): Promise<ConversationPage>;
  /** The event socket; absent for a subagent trace. */
  socket?: ConversationSocket;
  /** What a failed read means to the user; the library has no words of its own. */
  describeError?: (error: unknown) => E;
}

/** Items per page while loading toward a jump target (the route's maximum). */
export const JUMP_PAGE_LIMIT = 500;

/**
 * How `loadUntil` ended: the item is `held`; no older page is left and it is not there
 * (`missing`); a read `failed` (the error is in the state); or the run went `stale` (a reload,
 * a newer jump or a stop).
 */
export type LoadUntilResult = "held" | "missing" | "failed" | "stale";

/** `loading` until the first page; `ready` after it; `failed` when it could not be read. */
export type ConversationPhase = "loading" | "ready" | "failed";

export interface ConversationState<E = unknown> {
  sessionId: string;
  agentId: string | null;
  items: readonly ConversationItem[];
  olderCursor: string | null;
  live: boolean;
  /** FB-90: the hub's list does not hold the session (it was removed). */
  removed: boolean;
  /** FB-101: the project and the history's title of the session, for a header without a roster row. */
  session: { projectId: string; title: string | null } | null;
  truncated: boolean;
  phase: ConversationPhase;
  /** The last failed read; null when there is none. */
  error: E | null;
  loadingEarlier: boolean;
  /** Live updates: `off` (no socket), `pending`, `active`, or `refused` with the reason. */
  stream: { status: "off" | "pending" | "active" | "refused"; reason: string | null };
}

function initial<E>(deps: ConversationDeps<E>): ConversationState<E> {
  return {
    sessionId: deps.sessionId,
    agentId: deps.agentId ?? null,
    items: [],
    olderCursor: null,
    live: false,
    removed: false,
    session: null,
    truncated: false,
    phase: "loading",
    error: null,
    loadingEarlier: false,
    stream: { status: deps.socket ? "pending" : "off", reason: null },
  };
}

/** `items` followed by those of `more` whose itemId it does not hold yet. */
export function appendNew(
  items: readonly ConversationItem[],
  more: readonly ConversationItem[],
): ConversationItem[] {
  const seen = new Set(items.map((item) => item.itemId));
  const next = [...items];
  for (const item of more) {
    if (seen.has(item.itemId)) continue;
    seen.add(item.itemId);
    next.push(item);
  }
  return next;
}

/**
 * One open conversation (arch-epic Web client): reads the newest page, then subscribes with
 * `after` = its `headItemId` and appends live items deduplicated by itemId; a `reset` reloads
 * the newest page (frames that arrive meanwhile are applied after it); "load earlier" reads by
 * `olderCursor`; on every socket `ready` (a reconnect) it subscribes again with the last itemId
 * it holds. It renders only what the core sent (INV-1).
 */
export class ConversationStore<E = unknown> {
  private state: ConversationState<E>;
  private readonly listeners = new Set<() => void>();
  private readonly deps: ConversationDeps<E>;
  private readonly unsubscribers: Array<() => void> = [];
  private started = false;
  private stopped = false;
  /** Items from frames that arrived while the newest page (re)loads; null when none loads. */
  private buffered: ConversationItem[] | null = null;
  /** Bumped on every newest-page load, so a stale answer is dropped. */
  private loadSeq = 0;
  /** Bumped by every `loadUntil`: a newer jump cancels an older one. */
  private jumpSeq = 0;
  /** The "load earlier" read in flight, so a jump waits for it instead of racing it. */
  private earlierRun: Promise<void> | null = null;
  /** The newest-page (re)load in flight: earlier pages are read only after it. */
  private newestRun: Promise<void> | null = null;

  constructor(deps: ConversationDeps<E>) {
    this.deps = deps;
    this.state = initial(deps);
  }

  /** The same object until something changes. */
  getState = (): ConversationState<E> => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private set(patch: Partial<ConversationState<E>>): void {
    this.state = { ...this.state, ...patch };
    callAll(this.listeners);
  }

  /** Starts (or, after `stop`, restarts: React's StrictMode remounts) the view. */
  start(): void {
    if (this.started && !this.stopped) return;
    this.started = true;
    this.stopped = false;
    this.state = initial(this.deps);
    const { socket } = this.deps;
    if (socket) {
      this.unsubscribers.push(socket.onConversation((frame) => this.onFrame(frame)));
      this.unsubscribers.push(
        socket.onControl((frame) => {
          if (frame.op === "ready") this.resubscribe();
        }),
      );
    }
    void this.loadNewest(true);
  }

  stop(): void {
    if (!this.started || this.stopped) return;
    this.stopped = true;
    // An answer still in flight belongs to the stopped run.
    this.loadSeq += 1;
    this.buffered = null;
    for (const off of this.unsubscribers.splice(0)) off();
    if (this.deps.socket && this.state.stream.status !== "off") {
      this.deps.socket.send({ op: "unsubscribe", sessionId: this.deps.sessionId });
    }
  }

  /** Reads the page before the oldest item held. */
  loadEarlier(): Promise<void> {
    if (this.earlierRun !== null) return this.earlierRun;
    const run = this.readEarlier().finally(() => {
      if (this.earlierRun === run) this.earlierRun = null;
    });
    this.earlierRun = run;
    return run;
  }

  /**
   * Loads earlier pages (500 items each) until `itemId` is held, no page is left, a read
   * fails, or the run is stale. A failed read keeps the list and shows the error.
   */
  async loadUntil(itemId: string): Promise<LoadUntilResult> {
    const jump = ++this.jumpSeq;
    const holds = () => this.state.items.some((item) => item.itemId === itemId);
    await this.settled();
    // Only a reload that starts from here on makes this run stale.
    const seq = this.loadSeq;
    const stale = () => this.stopped || seq !== this.loadSeq || jump !== this.jumpSeq;
    for (;;) {
      if (stale()) return "stale";
      const done = holds() ? "held" : this.state.olderCursor === null ? "missing" : null;
      if (done !== null) {
        // A jump this one replaced may have left the flag on.
        if (this.state.loadingEarlier && this.earlierRun === null) {
          this.set({ loadingEarlier: false });
        }
        return done;
      }
      const cursor = this.state.olderCursor;
      if (cursor === null) return "missing";
      this.set({ loadingEarlier: true, error: null });
      try {
        const page = await this.deps.loadPage(cursor, JUMP_PAGE_LIMIT);
        if (stale()) return "stale";
        this.mergeOlder(page);
      } catch (error) {
        if (stale()) return "stale";
        this.set({ loadingEarlier: false, error: this.describe(error) });
        return "failed";
      }
    }
  }

  private mergeOlder(page: ConversationPage): void {
    const held = new Set(this.state.items.map((item) => item.itemId));
    const older = page.items.filter((item) => !held.has(item.itemId));
    this.set({
      items: [...older, ...this.state.items],
      olderCursor: page.olderCursor,
      truncated: this.state.truncated || page.truncated,
      loadingEarlier: false,
    });
  }

  /** Waits for the newest-page load in flight (and one that starts meanwhile). */
  private async settled(): Promise<void> {
    while (this.newestRun !== null) await this.newestRun;
    if (this.earlierRun !== null) await this.earlierRun.catch(() => {});
  }

  private async readEarlier(): Promise<void> {
    while (this.newestRun !== null) await this.newestRun;
    const cursor = this.state.olderCursor;
    if (cursor === null || this.state.loadingEarlier || this.stopped) return;
    // A newest-page (re)load or a stop meanwhile makes this answer stale.
    const seq = this.loadSeq;
    const stale = () => this.stopped || seq !== this.loadSeq;
    this.set({ loadingEarlier: true, error: null });
    try {
      const page = await this.deps.loadPage(cursor);
      if (stale()) return;
      this.mergeOlder(page);
    } catch (error) {
      if (stale()) return;
      this.set({ loadingEarlier: false, error: this.describe(error) });
    }
  }

  /**
   * FB-90: reads one item of the newest page and takes only `live` and `removed` from it; items,
   * cursor, scroll and the running loads stay as they are. A failed read changes nothing.
   */
  async refreshStatus(): Promise<void> {
    try {
      const page = await this.deps.loadPage(null, 1);
      if (this.stopped) return;
      this.set({ live: page.live, removed: page.removed === true, session: page.session ?? null });
    } catch {
      // The page keeps what it showed.
    }
  }

  /** Reads the newest page again (after a reset, or the user's retry). */
  reload(): Promise<void> {
    return this.loadNewest(false);
  }

  private describe(error: unknown): E {
    if (this.deps.describeError) return this.deps.describeError(error);
    // A thrown `null` or `undefined` must not read as "no error".
    return (error ?? new Error("The read failed.")) as E;
  }

  private loadNewest(first: boolean): Promise<void> {
    const run = this.runNewest(first).finally(() => {
      if (this.newestRun === run) this.newestRun = null;
    });
    this.newestRun = run;
    return run;
  }

  private async runNewest(first: boolean): Promise<void> {
    if (this.stopped) return;
    const seq = ++this.loadSeq;
    this.buffered = [];
    if (first) this.set({ phase: "loading", error: null });
    try {
      const page = await this.deps.loadPage(null);
      if (this.stopped || seq !== this.loadSeq) return;
      const items = appendNew(page.items, this.buffered ?? []);
      this.buffered = null;
      // Also when the first read failed or was replaced: nothing has subscribed yet.
      const subscribe = this.state.phase !== "ready";
      this.set({
        items,
        olderCursor: page.olderCursor,
        live: page.live,
        removed: page.removed === true,
        session: page.session ?? null,
        truncated: page.truncated,
        phase: "ready",
        error: null,
        loadingEarlier: false,
      });
      // When the socket is not live yet, its next `ready` subscribes instead.
      if (subscribe) {
        this.sendSubscribe(page.headItemId ?? items.at(-1)?.itemId ?? null);
      }
    } catch (error) {
      if (this.stopped || seq !== this.loadSeq) return;
      // Live items that came meanwhile stay: they are not sent again.
      const items = appendNew(this.state.items, this.buffered ?? []);
      this.buffered = null;
      this.set({
        items,
        phase: this.state.phase === "ready" ? "ready" : "failed",
        error: this.describe(error),
        loadingEarlier: false,
      });
    }
  }

  private sendSubscribe(after: string | null): void {
    const socket = this.deps.socket;
    if (!socket || this.stopped) return;
    socket.send({ op: "subscribe", sessionId: this.deps.sessionId, after });
  }

  /** A (re)connected socket: subscribe again from the last item held. */
  private resubscribe(): void {
    if (this.stopped || this.state.phase === "loading") return;
    this.set({ stream: { status: "pending", reason: null } });
    this.sendSubscribe(this.state.items.at(-1)?.itemId ?? null);
  }

  private onFrame(frame: ConversationStreamFrame): void {
    if (this.stopped || frame.sessionId !== this.deps.sessionId) return;
    if (frame.op === "subscription") {
      if (frame.status === "active") this.set({ stream: { status: "active", reason: null } });
      if (frame.status === "refused") {
        this.set({ stream: { status: "refused", reason: frame.reason ?? null } });
      }
      return;
    }
    if (frame.reset) {
      void this.loadNewest(false);
      return;
    }
    if (this.buffered !== null) {
      this.buffered.push(...frame.items);
      return;
    }
    const items = appendNew(this.state.items, frame.items);
    if (items.length !== this.state.items.length) this.set({ items });
  }
}
