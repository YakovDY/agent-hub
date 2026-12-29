import { fxSprite } from "./fx.ts";
import { glowOf } from "./glow.ts";
import { mix } from "./palette.ts";
import type { PixelBuffer } from "./pixels.ts";
import { SHAPES } from "./shapes.ts";
import { bodyMask, type Pose, sprite } from "./sprite.ts";

/**
 * Geometry of one atlas cell: the page's crowd plot (`A.R=9`, `A.sr=5`) with the slime's ground
 * point at (`cx`, `gy`). The page's plot is 44×44; the cell is 56×66 (E05 stories 4 and 5) so the effects that reach
 * past it (the pencil's last frames, the "!" bubble, rising Z) are not clipped (S1b deviation).
 */
export const CELL = { w: 56, h: 66, cx: 26, gy: 53 } as const;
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
  glow?: readonly [number, number];
  /** Horizontal shift of each of four horizontal bands of the body (the page's glitch). */
  glitch?: readonly number[];
}

/** FB-133: a slime's body in a frame: where a pointer touches it, whatever is drawn around it. */
export interface BodyStamp {
  /** The sprite's top-left in the frame. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** One byte per pixel: 1 inside the body. */
  mask: Uint8Array;
}

export interface KitOptions {
  /** Takes the body of every slime drawn. */
  bodies?: BodyStamp[] | undefined;
  /** The page's `A.sr`, the subagent half-width; default 5. */
  sr?: number;
  /** The slime's ground point inside the cell; default the cell point (a frame shifts by an integer). */
  cx?: number;
  gy?: number;
  /** Glow forced on every slime call (the selected atlases, FB-14 "Selected" 2). */
  glow?: readonly [number, number];
  /** Keys forced on every slime call (the held gesture rows: the pointer gives the pose's motion). */
  force?: Pick<SlimeOptions, "dx" | "dy" | "noShadow">;
}

export interface Kit {
  /** The frame buffer and the project colour: the round-3 appear draws the puddle and drops itself. */
  readonly g: PixelBuffer;
  readonly color: string;
  /** The shape's index (the art's `SHAPES` order): rounds 6 and 7 read `A.v`. */
  readonly shape: number;
  readonly sr: number;
  readonly cx: number;
  readonly gy: number;
  readonly R: number;
  readonly tall: number;
  slime(o?: SlimeOptions): {
    x: number;
    y: number;
    top: number;
    topx: number;
    /** The sprite's top-left and size in the frame (round 8: the yawn mouth is drawn on it). */
    sx: number;
    sy: number;
    W: number;
    H: number;
  };
  rect(x: number, y: number, w: number, h: number, col: string): void;
  top(sh?: number, dy?: number): number;
  /** Draws `draw` clipped to the rectangle (the page's `save`, `rect`, `clip`, `restore`). */
  clip(x: number, y: number, w: number, h: number, draw: () => void): void;
  fx(name: string, arg: string | number, x: number, y: number, s?: number): void;
  seg(x0: number, y0: number, x1: number, y1: number, col: string): void;
  ring(
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    col: string,
    th?: number,
    dither?: boolean,
    dash?: number,
    shift?: number,
  ): void;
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
 * `A.slime` (with its glow branch; the glitch branch is not used) and `A.rect`.
 */
export function createKit(
  g: PixelBuffer,
  shape: number,
  color: string,
  translucency: number,
  R = MAIN_R,
  opts: KitOptions = {},
): Kit {
  const tall = (SHAPES[shape] as (typeof SHAPES)[number]).tall;
  const A: Kit = {
    g,
    color,
    shape,
    sr: opts.sr ?? 5,
    cx: opts.cx ?? CELL.cx,
    gy: opts.gy ?? CELL.gy,
    R,
    tall,
    slime(call: SlimeOptions = {}) {
      const o = opts.force ? { ...call, ...opts.force } : call;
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
      if ((o.dis ?? 0) < 1) {
        opts.bodies?.push({ x: sx, y: sy, w: s.width, h: s.height, mask: bodyMask(s) });
      }
      const glow = opts.glow ?? o.glow;
      if (glow) g.drawImage(glowOf(s, glow[0], glow[1]), sx - glow[1], sy - glow[1]);
      if (o.glitch) {
        const q4 = Math.ceil(s.height / 4);
        for (let b = 0; b < 4; b++) {
          const y0 = b * q4;
          const hh = Math.min(q4, s.height - y0);
          if (hh > 0)
            g.drawImage(s, 0, y0, s.width, hh, sx + (o.glitch[b] || 0), sy + y0, s.width, hh);
        }
      } else g.drawImage(s, sx, sy);
      const sh = o.sh ?? 1;
      return {
        x,
        y,
        top: Math.round(y - S.tall * rr * sh),
        topx: Math.round(x + (o.lean || 0) * rr * (o.sw || 1)),
        sx,
        sy,
        W: s.width,
        H: s.height,
      };
    },
    rect(x, y, w, h, col) {
      g.fillStyle = col;
      g.fillRect(Math.round(x), Math.round(y), w, h);
    },
    clip(x, y, w, h, draw) {
      g.save();
      g.beginPath();
      g.rect(x, y, w, h);
      g.clip();
      try {
        draw();
      } finally {
        g.restore();
      }
    },
    top(sh = 1, dy = 0) {
      return A.gy - dy * A.R - A.tall * A.R * sh;
    },
    fx(name, arg, x, y, s = 1) {
      const c = fxSprite(name, arg);
      g.drawImage(
        c,
        Math.round(x - (c.width * s) / 2),
        Math.round(y - (c.height * s) / 2),
        c.width * s,
        c.height * s,
      );
    },
    seg(x0, y0, x1, y1, col) {
      g.fillStyle = col;
      const n = Math.max(1, Math.round(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))));
      for (let j = 0; j <= n; j++) {
        g.fillRect(
          Math.round(x0 + ((x1 - x0) * j) / n),
          Math.round(y0 + ((y1 - y0) * j) / n),
          1,
          1,
        );
      }
    },
    ring(cx, cy, rx, ry, col, th = 1, dither = false, dash = 0, shift = 0) {
      const n = Math.max(16, Math.ceil((Math.PI * 2 * Math.max(rx, ry) * 1.5) / 8) * 8);
      g.fillStyle = col;
      for (let j = 0; j < n; j++) {
        if (dither && j % 2) continue;
        if (dash && (j + shift) % 8 < 4) continue;
        const t = (j / n) * Math.PI * 2;
        g.fillRect(Math.round(cx + rx * Math.cos(t)), Math.round(cy + ry * Math.sin(t)), th, th);
      }
    },
  };
  return A;
}
