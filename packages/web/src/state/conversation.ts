import type {
  ClientFrame,
  ConversationItem,
  ConversationPage,
  ConversationStreamFrame,
  ReadyFrame,
  ResyncFrame,
} from "@agent-hub/contract";

/** What the store needs from the event socket (`EventSocket` implements it). */
export interface ConversationSocket {
  send(frame: ClientFrame): boolean;
  onConversation(listener: (frame: ConversationStreamFrame) => void): () => void;
  onControl(listener: (frame: ReadyFrame | ResyncFrame) => void): () => void;
}

export interface ConversationDeps {
  sessionId: string;
  /** Set for a subagent trace (read-only, not streamed). */
  agentId?: string | null;
  /** Reads one page: `before` = an `olderCursor`, null = the newest page. */
  loadPage(before: string | null): Promise<ConversationPage>;
  /** The event socket; absent for a subagent trace. */
  socket?: ConversationSocket;
  /** What a failed read means to the user. */
  describeError?: (error: unknown) => string;
}

/** `loading` until the first page; `ready` after it; `failed` when it could not be read. */
export type ConversationPhase = "loading" | "ready" | "failed";

export interface ConversationState {
  sessionId: string;
  agentId: string | null;
  items: readonly ConversationItem[];
  olderCursor: string | null;
  live: boolean;
  truncated: boolean;
  phase: ConversationPhase;
  error: string | null;
  loadingEarlier: boolean;
  /** Live updates: `off` (no socket), `pending`, `active`, or `refused` with the reason. */
  stream: { status: "off" | "pending" | "active" | "refused"; reason: string | null };
}

function initial(deps: ConversationDeps): ConversationState {
  return {
    sessionId: deps.sessionId,
    agentId: deps.agentId ?? null,
    items: [],
    olderCursor: null,
    live: false,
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
export class ConversationStore {
  private state: ConversationState;
  private readonly listeners = new Set<() => void>();
  private readonly deps: ConversationDeps;
  private readonly unsubscribers: Array<() => void> = [];
  private started = false;
  private stopped = false;
  /** Items from frames that arrived while the newest page (re)loads; null when none loads. */
  private buffered: ConversationItem[] | null = null;
  /** Bumped on every newest-page load, so a stale answer is dropped. */
  private loadSeq = 0;

  constructor(deps: ConversationDeps) {
    this.deps = deps;
    this.state = initial(deps);
  }

  getState = (): ConversationState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private set(patch: Partial<ConversationState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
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
  async loadEarlier(): Promise<void> {
    const cursor = this.state.olderCursor;
    if (cursor === null || this.state.loadingEarlier || this.stopped) return;
    // A newest-page (re)load or a stop meanwhile makes this answer stale.
    const seq = this.loadSeq;
    const stale = () => this.stopped || seq !== this.loadSeq;
    this.set({ loadingEarlier: true, error: null });
    try {
      const page = await this.deps.loadPage(cursor);
      if (stale()) return;
      const held = new Set(this.state.items.map((item) => item.itemId));
      const older = page.items.filter((item) => !held.has(item.itemId));
      this.set({
        items: [...older, ...this.state.items],
        olderCursor: page.olderCursor,
        truncated: this.state.truncated || page.truncated,
        loadingEarlier: false,
      });
    } catch (error) {
      if (stale()) return;
      this.set({ loadingEarlier: false, error: this.describe(error) });
    }
  }

  /** Reads the newest page again (after a reset, or the user's retry). */
  reload(): Promise<void> {
    return this.loadNewest(false);
  }

  private describe(error: unknown): string {
    return this.deps.describeError?.(error) ?? "The conversation could not be read.";
  }

  private async loadNewest(first: boolean): Promise<void> {
    if (this.stopped) return;
    const seq = ++this.loadSeq;
    this.buffered = [];
    if (first) this.set({ phase: "loading", error: null });
    try {
      const page = await this.deps.loadPage(null);
      if (this.stopped || seq !== this.loadSeq) return;
      const items = appendNew(page.items, this.buffered ?? []);
      this.buffered = null;
      this.set({
        items,
        olderCursor: page.olderCursor,
        live: page.live,
        truncated: page.truncated,
        phase: "ready",
        error: null,
        loadingEarlier: false,
      });
      // When the socket is not live yet, its next `ready` subscribes instead.
      if (first) {
        this.sendSubscribe(page.headItemId ?? items.at(-1)?.itemId ?? null);
      }
    } catch (error) {
      if (this.stopped || seq !== this.loadSeq) return;
      this.buffered = null;
      this.set({
        phase: this.state.phase === "ready" ? "ready" : "failed",
        error: this.describe(error),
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
