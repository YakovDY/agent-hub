/**
 * FB-109: today's local day, kept right on a page left open: a timer to the next local midnight,
 * capped, and a check when the page is visible, focused or shown again (a sleeping computer
 * delays timers, also under a page that stays visible).
 */
import { useEffect, useState } from "react";
import { localDayKey, nextLocalMidnight } from "./conversation-days.ts";

type EventSource = Pick<Window, "addEventListener" | "removeEventListener">;
type VisibilitySource = Pick<
  Document,
  "visibilityState" | "addEventListener" | "removeEventListener"
>;

/** The longest the timer waits before it looks at the clock again. */
export const DAY_CHECK_MS = 10 * 60_000;

/** Calls `onDay` with the current day at each local midnight and on return; returns the stop. */
export function watchDay(
  onDay: (dayKey: string) => void,
  page: VisibilitySource,
  view: EventSource,
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const check = () => {
    clearTimeout(timer);
    onDay(localDayKey(Date.now()));
    timer = setTimeout(check, Math.min(DAY_CHECK_MS, nextLocalMidnight(Date.now()) - Date.now()));
  };
  const onVisibility = () => {
    if (page.visibilityState === "visible") check();
  };
  page.addEventListener("visibilitychange", onVisibility);
  view.addEventListener("focus", check);
  view.addEventListener("pageshow", check);
  check();
  return () => {
    clearTimeout(timer);
    page.removeEventListener("visibilitychange", onVisibility);
    view.removeEventListener("focus", check);
    view.removeEventListener("pageshow", check);
  };
}

export function useToday(): string {
  const [today, setToday] = useState(() => localDayKey(Date.now()));
  useEffect(() => watchDay(setToday, document, window), []);
  return today;
}
