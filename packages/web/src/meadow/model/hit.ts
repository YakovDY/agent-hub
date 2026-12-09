/** The slimes drawn last frame, for hit testing (selection arrives in story 2). */
export interface HitBox {
  id: string;
  /** Screen box in art px of the field. */
  x: number;
  y: number;
  w: number;
  h: number;
  z: number;
}

/** The id under a field point, top-most (highest z) first; null if none. */
export function hitTest(boxes: readonly HitBox[], x: number, y: number): string | null {
  let best: HitBox | null = null;
  for (const b of boxes) {
    if (x < b.x || x >= b.x + b.w || y < b.y || y >= b.y + b.h) continue;
    if (best === null || b.z >= best.z) best = b;
  }
  return best?.id ?? null;
}
