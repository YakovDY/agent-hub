/**
 * FB-109: today's local day, kept right on a page left open: a timer to the next local midnight,
 * checked again when the page becomes visible (a sleeping computer delays timers).
 */
import { useEffect, useState } from "react";
import { localDayKey, nextLocalMidnight } from "./conversation-days.ts";

type VisibilitySource = Pick<
  Document,
  "visibilityState" | "addEventListener" | "removeEventListener"
>;

/** Calls `onDay` with the current day at each local midnight and on return; returns the stop. */
export function watchDay(onDay: (dayKey: string) => void, page: VisibilitySource): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const check = () => {
    clearTimeout(timer);
    onDay(localDayKey(Date.now()));
    timer = setTimeout(check, nextLocalMidnight(Date.now()) - Date.now());
  };
  const onVisibility = () => {
    if (page.visibilityState === "visible") check();
  };
  page.addEventListener("visibilitychange", onVisibility);
  check();
  return () => {
    clearTimeout(timer);
    page.removeEventListener("visibilitychange", onVisibility);
  };
}

export function useToday(): string {
  const [today, setToday] = useState(() => localDayKey(Date.now()));
  useEffect(() => watchDay(setToday, document), []);
  return today;
}
