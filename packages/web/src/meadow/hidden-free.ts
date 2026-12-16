import { useEffect, useState } from "react";

/** FB-46: how long the page stays hidden before the meadow frees its GPU and image memory. */
export const HIDDEN_FREE_GRACE_MS = 60_000;

/** The slice of `document` the gate reads. */
export interface VisibilityDoc {
  readonly visibilityState: string;
  addEventListener(type: "visibilitychange", listener: () => void): void;
  removeEventListener(type: "visibilitychange", listener: () => void): void;
}

export interface HiddenFreeOptions {
  doc: VisibilityDoc;
  onChange: (freed: boolean) => void;
  graceMs?: number;
  /** Timer seams for tests. */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/**
 * Reports `true` once the page has been hidden for the grace period, and `false` the moment it is
 * visible again (a hide shorter than the grace never reports). Returns the disposer; it cancels a
 * pending timer and removes the listener.
 */
export function watchHiddenFree(options: HiddenFreeOptions): () => void {
  const { doc, onChange, graceMs = HIDDEN_FREE_GRACE_MS } = options;
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((h) => clearTimeout(h as number));
  let timer: unknown = null;
  let freed = false;
  const clear = () => {
    if (timer !== null) clearTimer(timer);
    timer = null;
  };
  const sync = () => {
    clear();
    if (doc.visibilityState === "hidden") {
      timer = setTimer(() => {
        timer = null;
        freed = true;
        onChange(true);
      }, graceMs);
    } else if (freed) {
      freed = false;
      onChange(false);
    }
  };
  doc.addEventListener("visibilitychange", sync);
  sync();
  return () => {
    clear();
    doc.removeEventListener("visibilitychange", sync);
  };
}

/** True while the meadow's resources are freed because the page stayed hidden. */
export function useHiddenFreed(): boolean {
  const [freed, setFreed] = useState(false);
  useEffect(() => watchHiddenFree({ doc: document, onChange: setFreed }), []);
  return freed;
}
