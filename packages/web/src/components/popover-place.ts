/**
 * FB-75: where a popover rendered in the top-level fixed layer (a portal on `document.body`) sits
 * next to its trigger, so no clipping or scrolling ancestor can cut it. Pure; viewport coordinates.
 */

export interface PopoverPlacement {
  /** True when the popover opens above the trigger. */
  up: boolean;
  /** Distance from the viewport's top edge, px. */
  top: number;
  /** Distance from the viewport's left edge, px. */
  left: number;
  /** The popover's width, px (the wanted width, narrowed to the viewport). */
  width: number;
  /** The most height it may take on its side, px; more scrolls inside it. */
  maxHeight: number;
}

/**
 * Where to put a popover of `size` for a trigger at `anchor`: on the preferred side when it
 * fits, on the other side when only that fits, else on the roomier side with its height capped
 * to that room. Horizontally it starts at the trigger's left edge and is clamped into the
 * viewport, `margin` px from either edge.
 */
export function placePopover(
  anchor: { top: number; bottom: number; left: number },
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  preferred: "down" | "up" = "down",
  gap = 4,
  margin = 8,
): PopoverPlacement {
  const below = Math.max(0, viewport.height - anchor.bottom - gap - margin);
  const above = Math.max(0, anchor.top - gap - margin);
  const fits = (room: number) => size.height <= room;
  let up = preferred === "up";
  if (up ? !fits(above) : !fits(below)) {
    if (up ? fits(below) : fits(above)) up = !up;
    else up = above > below;
  }
  const maxHeight = up ? above : below;
  const height = Math.min(size.height, maxHeight);
  const raw = up ? anchor.top - gap - height : anchor.bottom + gap;
  const top = Math.max(margin, Math.min(raw, viewport.height - height - margin));
  const width = Math.max(0, Math.min(size.width, viewport.width - 2 * margin));
  const left = Math.max(margin, Math.min(anchor.left, viewport.width - width - margin));
  return { up, top, left, width, maxHeight };
}
