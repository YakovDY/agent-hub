import { mix } from "./palette.ts";
import type { PixelBuffer } from "./pixels.ts";
import { SHAPES } from "./shapes.ts";
import { type Pose, sprite } from "./sprite.ts";

/** Geometry of one 44×44 cell on the meadow: the page's crowd plot (`A.R=9`, `A.sr=5`). */
export const CELL = { w: 44, h: 44, cx: 22, gy: 35 } as const;
export const MAIN_R = 9;

export interface SlimeOptions extends Pose {
  R?: number;
  dx?: number;
  dy?: number;
  sy?: number;
  ax?: number;
  ay?: number;
  tint?: readonly [string, number];
  noShadow?: boolean;
}

export interface Kit {
  readonly cx: number;
  readonly gy: number;
  readonly R: number;
  readonly tall: number;
  slime(o?: SlimeOptions): { x: number; y: number; top: number; topx: number };
  rect(x: number, y: number, w: number, h: number, col: string): void;
}

/** The soft ground shadow of `slime-animations-1.html`, drawn into the frame as the page does. */
export function shadow(g: PixelBuffer, x: number, y: number, r: number): void {
  g.fillStyle = "rgba(28,60,30,.28)";
  const w = Math.max(2, Math.round(r));
  g.fillRect(x - w, y - 1, w * 2, 2);
  g.fillRect(x - w + 2, y - 2, w * 2 - 4, 4);
}

/**
 * The slice of the page's drawing kit `A` the main-slime stand-ins use. Ported verbatim from
 * `A.slime` and `A.rect` (glow and glitch belong to later stories: selection, subagents).
 */
export function createKit(
  g: PixelBuffer,
  shape: number,
  color: string,
  translucency: number,
  R = MAIN_R,
): Kit {
  const tall = (SHAPES[shape] as (typeof SHAPES)[number]).tall;
  const A: Kit = {
    cx: CELL.cx,
    gy: CELL.gy,
    R,
    tall,
    slime(o: SlimeOptions = {}) {
      const rr = o.R || A.R;
      const S = SHAPES[shape] as (typeof SHAPES)[number];
      const bx = o.ax !== undefined ? o.ax : A.cx + (o.dx || 0) * A.R;
      const gyy = o.ay !== undefined ? o.ay : A.gy;
      const x = Math.round(bx);
      const y = Math.round(gyy - (o.dy || 0) * rr);
      let col = color;
      if (o.tint) col = mix(col, o.tint[0], o.tint[1]);
      const s = sprite(shape, rr, o, col, translucency);
      if (!o.noShadow) {
        shadow(
          g,
          x,
          Math.round(gyy + (o.sy || 0) * A.R),
          rr * (o.sw || 1) * Math.max(0.45, 1 - (o.dy || 0) * 0.3),
        );
      }
      const sx = Math.round(x - s.width / 2);
      const sy = y - s.height + 2;
      g.drawImage(s, sx, sy);
      const sh = o.sh ?? 1;
      return {
        x,
        y,
        top: Math.round(y - S.tall * rr * sh),
        topx: Math.round(x + (o.lean || 0) * rr * (o.sw || 1)),
      };
    },
    rect(x, y, w, h, col) {
      g.fillStyle = col;
      g.fillRect(Math.round(x), Math.round(y), w, h);
    },
  };
  return A;
}
