import { ANIM_ORDER, type MainAnim, STAND_IN } from "./frames.ts";
import { CELL, createKit } from "./kit.ts";
import { PixelBuffer } from "./pixels.ts";

export interface AtlasSpec {
  shape: number;
  color: string;
  /** Body translucency, percent. */
  translucency: number;
}

export interface BakedAnim {
  count: number;
  fps: number;
  /** Top-left of each frame cell in the atlas, art px. */
  cells: ReadonlyArray<readonly [number, number]>;
}

/** One atlas per shape × colour: a row per animation, frames left to right, 1 art px = 1 texel. */
export interface BakedAtlas {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  cell: { w: number; h: number; ax: number; ay: number };
  anims: Partial<Record<MainAnim, BakedAnim>>;
}

const COLUMNS = 8;

/** One frame of one animation in its own 44×44 cell (the golden test hashes these). */
export function bakeFrame(id: MainAnim, i: number, spec: AtlasSpec): PixelBuffer {
  const frame = new PixelBuffer(CELL.w, CELL.h);
  STAND_IN[id].draw(createKit(frame, spec.shape, spec.color, spec.translucency), i);
  return frame;
}

export function bakeAtlas(spec: AtlasSpec): BakedAtlas {
  const atlas = new PixelBuffer(COLUMNS * CELL.w, ANIM_ORDER.length * CELL.h);
  const anims: Partial<Record<MainAnim, BakedAnim>> = {};
  ANIM_ORDER.forEach((id, row) => {
    const def = STAND_IN[id];
    const cells: Array<readonly [number, number]> = [];
    for (let i = 0; i < def.count; i++) {
      const frame = bakeFrame(id, i, spec);
      const x = i * CELL.w;
      const y = row * CELL.h;
      atlas.drawImage(frame, x, y);
      cells.push([x, y]);
    }
    anims[id] = { count: def.count, fps: def.fps, cells };
  });
  return {
    width: atlas.width,
    height: atlas.height,
    rgba: atlas.data,
    cell: { w: CELL.w, h: CELL.h, ax: CELL.cx, ay: CELL.gy },
    anims,
  };
}
