/**
 * The core switches a plugin off above 1000 events in 10 s (FB-83 R4). The forwarder keeps to its
 * own pace; everything else that follows the other computer's traffic goes through a budget of
 * its own, so a burst there is late here and never a flood.
 */
export const PACE_WINDOW_MS = 10_000;
/** How soon a full budget is tried again. */
const PACE_RETRY_MS = 250;
/** Per 10 s; with the forwarder's 80 at most they stay below the flood limit. */
export const ATTENTION_EVENTS = 200;
export const SUBAGENT_EVENTS = 300;
export const CONVERSATION_EVENTS = 200;

export interface Pacer {
  /** How many events fit into the window now. */
  room(): number;
  /**
   * Runs `run` (one event) now if it fits, else later, in order. A later call with the same
   * `key` takes the place of one that still waits. A `run` that returns false sent nothing and
   * is not counted.
   */
  send(run: () => unknown, key?: string): void;
  /** Forgets what waits under `key`. */
  cancel(key: string): void;
  /** Runs `run` at once, also over the budget, and counts it. */
  now(run: () => void): void;
  stop(): void;
}

export function createPacer(limit: number): Pacer {
  let sentAt: number[] = [];
  const queue = new Map<string | symbol, () => unknown>();
  let timer: NodeJS.Timeout | null = null;

  const room = (): number => {
    const at = Date.now();
    // `abs`: a clock that was set back must not hold the events until it catches up.
    sentAt = sentAt.filter((time) => Math.abs(at - time) < PACE_WINDOW_MS);
    return Math.max(0, limit - sentAt.length);
  };

  const now = (run: () => void): void => {
    sentAt.push(Date.now());
    run();
  };

  const drain = (): void => {
    for (const [key, run] of queue) {
      if (room() === 0) break;
      queue.delete(key);
      sentAt.push(Date.now());
      if (run() === false) sentAt.pop();
    }
    if (queue.size === 0 || timer) return;
    timer = setTimeout(() => {
      timer = null;
      drain();
    }, PACE_RETRY_MS);
    timer.unref();
  };

  return {
    room,
    send(run, key) {
      queue.set(key ?? Symbol(), run);
      drain();
    },
    cancel: (key) => {
      queue.delete(key);
    },
    now,
    stop() {
      if (timer) clearTimeout(timer);
      timer = null;
      queue.clear();
    },
  };
}
