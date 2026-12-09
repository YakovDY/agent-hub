import { PixelBuffer } from "./pixels.ts";

const cache = new WeakMap<PixelBuffer, Map<string, PixelBuffer>>();

/**
 * The gold glow of `slime-animations-1.html` `glowOf`, ported verbatim: an inner solid halo of
 * radius `r1` and an outer dithered one of radius `r2`, as one sprite `r2` px larger on every
 * side, cached per sprite (AD-85). Always opaque; baked into the atlas frames, never a filter.
 */
export function glowOf(s: PixelBuffer, r1: number, r2: number): PixelBuffer {
  let perSprite = cache.get(s);
  if (perSprite === undefined) {
    perSprite = new Map();
    cache.set(s, perSprite);
  }
  const key = `${r1},${r2}`;
  const hit = perSprite.get(key);
  if (hit) return hit;
  const Pd = r2;
  const W = s.width + 2 * Pd;
  const H = s.height + 2 * Pd;
  const union = (r: number): Uint8ClampedArray => {
    const t = new PixelBuffer(W, H);
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (dx * dx + dy * dy <= r * r + r * 0.8) t.drawImage(s, Pd + dx, Pd + dy);
      }
    }
    return t.data;
  };
  const inner = r1 > 0 ? union(r1) : null;
  const outer = union(r2);
  const c = new PixelBuffer(W, H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      let col: readonly [number, number, number] | null = null;
      if (inner && (inner[i + 3] as number) > 0) col = [255, 233, 138];
      else if ((outer[i + 3] as number) > 0 && (x + y) % 2 === 0) col = [255, 205, 64];
      if (col) {
        c.data[i] = col[0];
        c.data[i + 1] = col[1];
        c.data[i + 2] = col[2];
        c.data[i + 3] = 255;
      }
    }
  }
  perSprite.set(key, c);
  return c;
}
