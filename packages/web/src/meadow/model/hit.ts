import type { BodyStamp } from "../art/kit.ts";

/** A slime drawn last frame, for hit testing. */
export interface HitBox {
  id: string;
  /** Screen box in art px of the field. */
  x: number;
  y: number;
  w: number;
  h: number;
  z: number;
  /**
   * FB-133: the bodies inside the box, in its own px (`size` art px of the field each). A point
   * that touches none of them goes through to the slime behind. Absent: the whole box counts.
   */
  bodies?: readonly BodyStamp[];
  size?: number;
}

function touches(box: HitBox, x: number, y: number): boolean {
  if (x < box.x || x >= box.x + box.w || y < box.y || y >= box.y + box.h) return false;
  if (box.bodies === undefined) return true;
  const px = Math.floor((x - box.x) / (box.size ?? 1));
  const py = Math.floor((y - box.y) / (box.size ?? 1));
  return box.bodies.some((b) => {
    const u = px - b.x;
    const v = py - b.y;
    return u >= 0 && u < b.w && v >= 0 && v < b.h && b.mask[v * b.w + u] === 1;
  });
}

/** The id under a field point, top-most (highest z) first; null if none. */
export function hitTest(boxes: readonly HitBox[], x: number, y: number): string | null {
  let best: HitBox | null = null;
  for (const b of boxes) {
    if (best !== null && b.z < best.z) continue;
    if (touches(b, x, y)) best = b;
  }
  return best?.id ?? null;
}
