/**
 * FB-109: where the full-date tooltip of a time goes, inside the chat's scroll area: above the
 * time, below it when there is no room above, and never past a side. Pure.
 */
export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Space between the time and the tooltip, and kept from the area's sides. */
export const TIP_GAP = 4;

/** `left` and `top` are relative to the time's own top left corner. */
export function placeTimeTip(
  time: Box,
  area: Box,
  tip: { width: number; height: number },
): { left: number; top: number } {
  const above = time.top - TIP_GAP - tip.height;
  const below = time.bottom + TIP_GAP;
  // Below only when above is cut off and below has more room.
  const down = above < area.top && area.bottom - time.bottom > time.top - area.top;
  const left = Math.max(area.left + TIP_GAP, Math.min(time.left, area.right - TIP_GAP - tip.width));
  return { left: left - time.left, top: (down ? below : above) - time.top };
}
