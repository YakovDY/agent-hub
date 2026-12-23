/**
 * FB-110: the permission mode picked for a resting session's next continue, by session id: the
 * chat's chip writes it, and the chat, the meadow and the history send it. Memory only.
 * `""` is the user's settings; no entry is no pick.
 */
import { useSyncExternalStore } from "react";

const picks = new Map<string, string>();
const listeners = new Set<() => void>();

export const modePicks = {
  get: (sessionId: string): string | null => picks.get(sessionId) ?? null,
  /** Null forgets the pick: it was sent, or the session runs. */
  set(sessionId: string, mode: string | null): void {
    if (modePicks.get(sessionId) === mode) return;
    if (mode === null) picks.delete(sessionId);
    else picks.set(sessionId, mode);
    for (const listener of listeners) listener();
  },
  /** A running session is switched at once, whoever set it running and whatever page is open. */
  forgetRunning(sessions: ReadonlyArray<{ sessionId: string; steer: { message: boolean } }>): void {
    if (picks.size === 0) return;
    for (const one of sessions) {
      if (one.steer.message) modePicks.set(one.sessionId, null);
    }
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

export function useModePick(sessionId: string): string | null {
  const read = () => modePicks.get(sessionId);
  return useSyncExternalStore(modePicks.subscribe, read, read);
}
