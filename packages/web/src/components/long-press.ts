/**
 * FB-109: a long press by touch or pen. It never prevents the gesture itself: a finger that
 * moves (a scroll), lifts early or is taken by the browser cancels it.
 */
export const LONG_PRESS_MS = 500;
/** How far a resting finger may drift, in CSS px. */
export const LONG_PRESS_SLOP = 10;

export interface PressPoint {
  pointerType: string;
  clientX: number;
  clientY: number;
}

export function createLongPress(onLongPress: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let from: PressPoint | null = null;
  const cancel = () => {
    clearTimeout(timer);
    from = null;
  };
  return {
    start(point: PressPoint) {
      cancel();
      // A mouse has hover.
      if (point.pointerType === "mouse") return;
      from = { pointerType: point.pointerType, clientX: point.clientX, clientY: point.clientY };
      timer = setTimeout(() => {
        from = null;
        onLongPress();
      }, LONG_PRESS_MS);
    },
    move(point: Pick<PressPoint, "clientX" | "clientY">) {
      if (from === null) return;
      const moved = Math.hypot(point.clientX - from.clientX, point.clientY - from.clientY);
      if (moved > LONG_PRESS_SLOP) cancel();
    },
    cancel,
  };
}
