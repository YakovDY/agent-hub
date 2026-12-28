/** FB-121: which presses belong to the context menu and never start a gesture of the meadow. */

export interface Press {
  button: number;
  ctrlKey: boolean;
  pointerType?: string;
}

/** A right button, or Ctrl held with the main button on a Mac. */
export function isMenuPress(press: Press, mac: boolean): boolean {
  return press.button === 2 || (mac && press.button === 0 && press.ctrlKey);
}

/** Touch and pen keep their gestures: the long press that fires `contextmenu` opens nothing. */
export function opensMenu(lastPointerType: string): boolean {
  return lastPointerType !== "touch" && lastPointerType !== "pen";
}

/** Where a box of `size` opens at a point: beside it, flipped and kept inside the window. */
export function placeAt(
  at: { x: number; y: number },
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  margin = 8,
): { left: number; top: number } {
  const fit = (point: number, length: number, room: number) => {
    const start = point + length + margin <= room ? point : point - length;
    return Math.max(margin, Math.min(start, room - length - margin));
  };
  return {
    left: fit(at.x, size.width, viewport.width),
    top: fit(at.y, size.height, viewport.height),
  };
}
