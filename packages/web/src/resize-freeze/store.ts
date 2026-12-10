import { useSyncExternalStore } from "react";

/**
 * Whether the hub is being resized by the sidebar handle (FB-47), shared with the meadow, which
 * freezes while it is true. Lives outside `meadow/` so the eager bundle never imports the meadow
 * (AD-96). The handle publishes, the meadow reads.
 */
export const KEY_BURST_MS = 150;

export interface ResizeFreezeDeps {
  setTimeout: (callback: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}

export interface ResizeFreezeStore {
  /** True while a drag is on or a keyboard burst has not yet cooled down. */
  get(): boolean;
  /** A pointer drag starts. */
  begin(): void;
  /** The drag ends or is cancelled. */
  end(): void;
  /** A keyboard resize step: a short burst that clears `KEY_BURST_MS` after the last call. */
  pulse(): void;
  subscribe(listener: () => void): () => void;
}

export function createResizeFreezeStore(
  deps: ResizeFreezeDeps = {
    setTimeout: (cb, ms) => setTimeout(cb, ms),
    clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  },
): ResizeFreezeStore {
  let dragging = false;
  let pulsing = false;
  let timer: unknown = null;
  let last = false;
  const listeners = new Set<() => void>();
  const publish = () => {
    const now = dragging || pulsing;
    if (now === last) return;
    last = now;
    for (const listener of [...listeners]) listener();
  };
  return {
    get: () => last,
    begin() {
      dragging = true;
      publish();
    },
    end() {
      dragging = false;
      publish();
    },
    pulse() {
      if (timer !== null) deps.clearTimeout(timer);
      pulsing = true;
      timer = deps.setTimeout(() => {
        timer = null;
        pulsing = false;
        publish();
      }, KEY_BURST_MS);
      publish();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export const resizeFreeze: ResizeFreezeStore = createResizeFreezeStore();

/** True while the sidebar is being resized, re-read on every change. */
export function useResizing(store: ResizeFreezeStore = resizeFreeze): boolean {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}
