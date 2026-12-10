import { useSyncExternalStore } from "react";

/**
 * The session whose slime the pointer is over on the meadow (FB-33), shared with the desktop
 * sidebar. Lives outside `meadow/` so the sidebar and the eager bundle never import the meadow
 * (AD-96). One direction only: the meadow publishes, the sidebar reads.
 */
export interface HoverLinkStore {
  get(): string | null;
  /** Publishes the hovered session id, or null to clear; listeners run only on a change. */
  set(sessionId: string | null): void;
  subscribe(listener: () => void): () => void;
}

export function createHoverLinkStore(): HoverLinkStore {
  let current: string | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set(sessionId) {
      if (sessionId === current) return;
      current = sessionId;
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export const hoverLink: HoverLinkStore = createHoverLinkStore();

/** The hovered session id (null when none), re-read on every change. */
export function useHoveredSession(store: HoverLinkStore = hoverLink): string | null {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}
