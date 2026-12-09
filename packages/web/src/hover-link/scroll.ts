/** How long a slime must stay hovered before the sidebar scrolls to its row (FB-33). */
export const DWELL_MS = 150;

export interface Box {
  top: number;
  bottom: number;
}

/** The row needs a scroll when it is not fully inside the list's visible box. */
export function needsScroll(row: Box, list: Box): boolean {
  return row.top < list.top || row.bottom > list.bottom;
}

/**
 * The dwell/scroll decision as one pure function: scroll only after the dwell, not during a
 * lift or carry, and only when the row is not already fully visible.
 */
export function shouldScroll(input: {
  dwellMs: number;
  lifting: boolean;
  row: Box;
  list: Box;
}): boolean {
  return !input.lifting && input.dwellMs >= DWELL_MS && needsScroll(input.row, input.list);
}

/** The nearest ancestor that scrolls vertically, else the viewport box. */
export function scrollBox(el: HTMLElement): Box {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const overflow = getComputedStyle(p).overflowY;
    if (overflow === "auto" || overflow === "scroll") {
      const r = p.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom };
    }
  }
  return { top: 0, bottom: window.innerHeight };
}
