import { PAL } from "./fx.ts";
import { CELL } from "./kit.ts";
import type { PixelBuffer } from "./pixels.ts";
import { sprite } from "./sprite.ts";

/** Size of the FB-26 unseen-update dot, art px. */
export const DOT = 5;

/**
 * The row (in the cell) of the topmost opaque pixel of the shape's resting sprite placed as
 * `kit.slime` places it at the cell point: a drop is taller than a dome, and the eared shape's
 * ears stick out above its body (E05 story 4).
 */
export function restTop(shape: number, R: number): number {
  const s = sprite(shape, R, {}, "#8B8D98", 10);
  let first = s.height;
  for (let y = 0; y < s.height && first === s.height; y++) {
    for (let x = 0; x < s.width; x++) {
      if ((s.data[(y * s.width + x) * 4 + 3] as number) > 0) {
        first = y;
        break;
      }
    }
  }
  return CELL.gy - s.height + 2 + first;
}

/**
 * The FB-26 dot: 5×5, outline `PAL.k`, the project colour inside, one white highlight pixel at
 * the top left, centred on the cell's ground x and 3 px above the standing slime's head. A UI
 * marker like the sidebar's `UnseenDot`, not slime art (so it has a pixel test, not a page golden).
 */
export function drawDot(g: PixelBuffer, shape: number, color: string, R: number): void {
  const x0 = CELL.cx - 2;
  const y0 = restTop(shape, R) - 3 - (DOT - 1);
  for (let y = 0; y < DOT; y++) {
    for (let x = 0; x < DOT; x++) {
      const corner = (x === 0 || x === DOT - 1) && (y === 0 || y === DOT - 1);
      if (corner) continue;
      const edge = x === 0 || y === 0 || x === DOT - 1 || y === DOT - 1;
      g.fillStyle = edge ? (PAL.k as string) : x === 1 && y === 1 ? "#fff" : color;
      g.fillRect(x0 + x, y0 + y, 1, 1);
    }
  }
}
