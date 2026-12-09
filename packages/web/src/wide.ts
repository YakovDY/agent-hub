import { useSyncExternalStore } from "react";

/** The breakpoint of the desktop layout: the meadow mounts only above 720 px (AD-96). */
export const WIDE_QUERY = "(min-width: 721px)";

function subscribe(listener: () => void): () => void {
  const query = window.matchMedia(WIDE_QUERY);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}

/** True while the window is wider than 720 px; false on the server and without `matchMedia`. */
export function useWideWindow(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => typeof window !== "undefined" && window.matchMedia(WIDE_QUERY).matches,
    () => false,
  );
}
