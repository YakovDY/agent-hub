import { clampValue, type MeadowSettings } from "./schema.ts";

/** Keyboard step of the sidebar drag handle, CSS px (FB-39). */
export const SIDEBAR_KEY_STEP = 16;

export type SidebarSide = "left" | "right";

/** The `sidebarSide` setting as a side; anything but 1 is the left. */
export function sidebarSideOf(settings: Pick<MeadowSettings, "sidebarSide">): SidebarSide {
  return settings.sidebarSide === 1 ? "right" : "left";
}

/** A dragged or typed width as a whole number inside the setting's bounds. */
export function clampSidebarWidth(px: number): number {
  return Math.round(clampValue("sidebarWidth", px));
}

/** The width for a pointer at `pointerX` (viewport px) with the hub spanning `left..right`. */
export function widthFromPointer(
  pointerX: number,
  hub: { left: number; right: number },
  side: SidebarSide,
): number {
  return clampSidebarWidth(side === "left" ? pointerX - hub.left : hub.right - pointerX);
}

/**
 * The width after a key on the handle, or null when the key is not one it uses. The arrow points
 * where the divider moves: on a left sidebar → widens, on a right one ← widens.
 */
export function widthFromKey(key: string, width: number, side: SidebarSide): number | null {
  const grow = side === "left" ? "ArrowRight" : "ArrowLeft";
  const shrink = side === "left" ? "ArrowLeft" : "ArrowRight";
  if (key === grow) return clampSidebarWidth(width + SIDEBAR_KEY_STEP);
  if (key === shrink) return clampSidebarWidth(width - SIDEBAR_KEY_STEP);
  return null;
}

/** FB-46: the `meadowOn` setting; anything but 0 is on. */
export function meadowOnOf(settings: Pick<MeadowSettings, "meadowOn">): boolean {
  return settings.meadowOn !== 0;
}
