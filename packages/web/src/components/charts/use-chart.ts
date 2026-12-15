import { type KeyboardEvent, type RefObject, useCallback, useEffect, useState } from "react";
import { stepIndex } from "./chart-math.ts";

/** The width of an element, kept up to date; `fallback` before it is measured (and on the server). */
export function useElementWidth(ref: RefObject<HTMLElement | null>, fallback: number): number {
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const read = () => {
      const w = Math.round(element.getBoundingClientRect().width);
      if (w > 0) setWidth(w);
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

/**
 * Which row or point of a chart is active (hover, tap or keyboard): the chart is one tab stop and
 * the arrows step through its items.
 */
export function useChartActive(count: number) {
  const [active, setActive] = useState<number | null>(null);
  const onKeyDown = useCallback(
    (event: KeyboardEvent) => {
      const next = stepIndex(active, event.key, count);
      if (next === active && event.key !== "Escape") return;
      if (
        !["ArrowRight", "ArrowLeft", "ArrowUp", "ArrowDown", "Home", "End", "Escape"].includes(
          event.key,
        )
      )
        return;
      event.preventDefault();
      setActive(next);
    },
    [active, count],
  );
  const clear = useCallback(() => setActive(null), []);
  // FB-81: a touch has no hover to leave, so a press anywhere (captured before the chart's own
  // press sets its mark) hides the tooltip; a press on a mark shows that one instead.
  const shown = active !== null;
  useEffect(() => {
    if (!shown || typeof document === "undefined") return;
    document.addEventListener("pointerdown", clear, true);
    return () => document.removeEventListener("pointerdown", clear, true);
  }, [shown, clear]);
  return { active: active !== null && active < count ? active : null, setActive, onKeyDown, clear };
}
