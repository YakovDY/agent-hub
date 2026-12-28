/**
 * FB-120: messages the agent took but has not read yet, so the conversation does not hold them.
 * Kept in the page's memory only, per session. The item that replaces one has the message's own
 * id: `<agentMessageId>:<block index>`.
 */

/** `held`: not shown yet; `unseen`: the turn ended and the chat still has no such item. */
export type PendingPhase = "held" | "waiting" | "unseen";

export interface PendingMessage {
  agentMessageId: string;
  text: string;
  /** Names of the attached files. */
  files: readonly string[];
  phase: PendingPhase;
  /** The last item held when first compared; undefined until then. */
  after?: string | null;
}

/** An idle agent writes the item within 100 ms: no block flickers for it. */
export const PENDING_SHOW_MS = 300;
/** How long the session is quiet before the conversation is read once more. */
export const PENDING_QUIET_MS = 5_000;

const NONE: readonly PendingMessage[] = [];

type Items = ReadonlyArray<{ itemId: string }>;

export function hasArrived(items: Items, agentMessageId: string): boolean {
  const prefix = `${agentMessageId}:`;
  return items.some((item) => item.itemId.startsWith(prefix));
}

/** The messages to draw under `items`. */
export function shownPending(
  messages: readonly PendingMessage[],
  items: Items,
): readonly PendingMessage[] {
  return messages.filter((m) => m.phase !== "held" && !hasArrived(items, m.agentMessageId));
}

export class PendingStore {
  private readonly sessions = new Map<string, readonly PendingMessage[]>();
  private readonly listeners = new Set<() => void>();

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** The same array until something of this session changes. */
  list(sessionId: string): readonly PendingMessage[] {
    return this.sessions.get(sessionId) ?? NONE;
  }

  add(sessionId: string, message: Pick<PendingMessage, "agentMessageId" | "text" | "files">): void {
    const list = this.list(sessionId);
    const id = message.agentMessageId;
    if (list.some((m) => m.agentMessageId === id)) return;
    this.put(sessionId, [...list, { ...message, phase: "held" }]);
    setTimeout(() => this.change(sessionId, [id], "held", "waiting"), PENDING_SHOW_MS);
  }

  /**
   * Drops what the conversation now holds. Also drops, without a word, what was sent before the
   * page's oldest item: its own item may be there, out of reach.
   */
  settle(sessionId: string, items: Items, hasOlder: boolean): void {
    const list = this.list(sessionId);
    if (list.length === 0) return;
    const last = items.at(-1)?.itemId ?? null;
    let changed = false;
    const next = list.flatMap((m) => {
      const outOfReach =
        hasOlder && typeof m.after === "string" && !items.some((i) => i.itemId === m.after);
      if (hasArrived(items, m.agentMessageId) || outOfReach) {
        changed = true;
        return [];
      }
      if (m.after !== undefined) return [m];
      changed = true;
      return [{ ...m, after: last }];
    });
    if (changed) this.put(sessionId, next);
  }

  markUnseen(sessionId: string, ids: readonly string[]): void {
    this.change(sessionId, ids, null, "unseen");
  }

  private change(
    sessionId: string,
    ids: readonly string[],
    from: PendingPhase | null,
    to: PendingPhase,
  ): void {
    let changed = false;
    const next = this.list(sessionId).map((m) => {
      if (!ids.includes(m.agentMessageId) || m.phase === to) return m;
      if (from !== null && m.phase !== from) return m;
      changed = true;
      return { ...m, phase: to };
    });
    if (changed) this.put(sessionId, next);
  }

  private put(sessionId: string, list: readonly PendingMessage[]): void {
    if (list.length === 0) this.sessions.delete(sessionId);
    else this.sessions.set(sessionId, list);
    for (const listener of this.listeners) listener();
  }
}

export const pendingMessages = new PendingStore();

/** Keeps a sent message when its answer names it; without the name nothing changes. */
export function noteSent(
  store: PendingStore,
  sessionId: string,
  answer: unknown,
  text: string,
  files: readonly string[],
): void {
  const id = (answer as { agentMessageId?: unknown } | null | undefined)?.agentMessageId;
  if (typeof id === "string" && id !== "") {
    store.add(sessionId, { agentMessageId: id, text, files });
  }
}

/** Whether no turn is running: `waiting` (for an approval) is still inside one. */
export function turnOver(session: { state: string } | undefined): boolean {
  return session === undefined || (session.state !== "working" && session.state !== "waiting");
}

/**
 * The turn is over: one fresh read of the newest page. What it holds is loaded into the view
 * (`reload`, a lagging stream); the rest is said to be not visible. A failed read says the same.
 */
export async function checkPending(
  store: PendingStore,
  sessionId: string,
  ids: readonly string[],
  read: () => Promise<{ items: Items }>,
  reload: () => unknown,
  stale: () => boolean = () => false,
): Promise<void> {
  let items: Items = [];
  try {
    ({ items } = await read());
  } catch {
    // Unknown stays unknown.
  }
  if (stale()) return;
  if (ids.some((id) => hasArrived(items, id))) reload();
  store.markUnseen(
    sessionId,
    ids.filter((id) => !hasArrived(items, id)),
  );
}
