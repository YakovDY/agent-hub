import { EYE, mix, ramp } from "./palette.ts";
import { PixelBuffer } from "./pixels.ts";
import { BAYER, width as bodyWidth, SHAPES } from "./shapes.ts";

export interface Pose {
  sw?: number;
  sh?: number;
  lean?: number;
  eye?: string;
  mouth?: string;
  dis?: number;
  /** No shine on the body (the round-3 puddle blob). */
  noShine?: boolean;
}

const q = (x: number | undefined, n: number): number => Math.round((x || 0) * n) / n;

const pat = (g: PixelBuffer, arr: string[], px: number, py: number, col: string): void => {
  g.fillStyle = col;
  arr.forEach((r, j) => {
    [...r].forEach((c, i) => {
      if (c === "1") g.fillRect(px + i, py + j, 1, 1);
    });
  });
};
const X5 = ["10001", "01010", "00100", "01010", "10001"];
const X3 = ["101", "010", "101"];
const ring5 = (k: number): string[] => {
  const a: string[][] = [];
  for (let j = 0; j < 5; j++) {
    let r = "";
    for (let i = 0; i < 5; i++) {
      const m = Math.max(Math.abs(i - 2), Math.abs(j - 2));
      r +=
        (m === 2 && !(Math.abs(i - 2) === 2 && Math.abs(j - 2) === 2)) || (i === 2 && j === 2)
          ? "1"
          : "0";
    }
    a.push(r.split(""));
  }
  const gap = (
    [
      [2, 0],
      [4, 2],
      [2, 4],
      [0, 2],
    ] as const
  )[k % 4] as readonly [number, number];
  (a[gap[1]] as string[])[gap[0]] = "0";
  return a.map((r) => r.join(""));
};
const ring3 = (k: number): string[] => {
  const a: string[][] = [];
  for (let j = 0; j < 3; j++) {
    let r = "";
    for (let i = 0; i < 3; i++) r += i === 1 && j === 1 ? "0" : "1";
    a.push(r.split(""));
  }
  const gap = (
    [
      [1, 0],
      [2, 1],
      [1, 2],
      [0, 1],
    ] as const
  )[k % 4] as readonly [number, number];
  (a[gap[1]] as string[])[gap[0]] = "0";
  return a.map((r) => r.join(""));
};

const cache = new Map<string, PixelBuffer>();
const masks = new WeakMap<PixelBuffer, Uint8Array>();

/** FB-133: the body's own shape, one byte per pixel of a `sprite()`: 1 inside the outline. */
export function bodyMask(s: PixelBuffer): Uint8Array {
  return masks.get(s) ?? new Uint8Array(s.width * s.height);
}

/**
 * One pixel sprite: shape `v`, half-width `R` in pixels, pose `o`, project colour. Verbatim port
 * of `slime-animations-1.html` `sprite()`, with the body translucency a parameter (percent; the
 * page's `clear` is `translucency / 100`). Body pixels get alpha `round(255 × (1 − t/100))`,
 * outline, face and shine stay opaque (AD-85).
 */
export function sprite(
  v: number,
  R: number,
  o: Pose,
  color: string,
  translucency: number,
): PixelBuffer {
  const clear = translucency / 100;
  const sw = q(o.sw ?? 1, 20);
  const sh = q(o.sh ?? 1, 20);
  const ln = q(o.lean, 25);
  const eye = o.eye || "open";
  const mouth = o.mouth || "smile";
  const dis = q(o.dis, 8);
  const key = [v, R, sw, sh, ln, eye, mouth, dis, color, clear, o.noShine ? 1 : 0].join();
  const hit = cache.get(key);
  if (hit) return hit;
  const S = SHAPES[v] as (typeof SHAPES)[number];
  const hw = R * sw;
  const ht = R * S.tall * sh;
  const W = Math.ceil(2 * hw * (1 + Math.abs(ln)) * 1.05) + 6;
  const H = Math.ceil(ht * 1.14 + (v === 3 ? R * 0.55 : 0)) + 4;
  const cx = (W - 1) / 2;
  const base = H - 2;
  const lean = (h: number) => ln * Math.max(0, Math.min(1, h)) ** 1.6;
  const inside = (px: number, py: number): boolean => {
    const x = (px - cx) / hw;
    const h = (base - py - 0.5) / ht;
    if (h < 0) return false;
    if (v === 3) {
      for (const s of [-1, 1]) {
        const ex = (x - ln - s * 0.5) / 0.21;
        const ey = (h - 0.98) / 0.36;
        const k = ex - s * ey * 0.35;
        if (k * k + ey * ey < 1) return true;
      }
    }
    return h <= 1 && Math.abs(x - lean(h)) <= (bodyWidth[v] as (h: number) => number)(h);
  };
  const g = new PixelBuffer(W, H);
  const mask = new Uint8Array(W * H);
  masks.set(g, mask);
  const P = ramp(color);
  const dot = (x: number, y: number, col: string, w = 1, hh = 1): void => {
    g.fillStyle = col;
    g.fillRect(Math.round(x), Math.round(y), w, hh);
  };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (!inside(x, y)) continue;
      mask[y * W + x] = 1;
      const edge = !inside(x - 1, y) || !inside(x + 1, y) || !inside(x, y - 1) || !inside(x, y + 1);
      const nx = (x - cx) / hw;
      const h = (base - y) / ht;
      const l = 0.62 * h - 0.5 * nx - nx * nx * 0.12;
      let col = l > 0.56 ? P.high : l < 0.06 ? P.low : P.mid;
      if (v === 2) {
        const ix = Math.abs(nx);
        const top = h > 0.8;
        col = top ? P.high : ix > 0.66 && nx > 0 ? P.low : h < 0.16 ? P.low : P.mid;
      }
      if (edge) col = l > 0.62 ? P.low : P.line;
      g.globalAlpha = edge ? 1 : 1 - clear;
      dot(x, y, col);
      g.globalAlpha = 1;
    }
  }
  const u = Math.max(1, Math.round(R / 8));
  const at = (h: number) => base - h * ht;
  const big = R > 12;
  const gx = ([-0.5, -0.36, -0.62, -0.5] as const)[v] as number;
  const gy = ([0.7, 0.5, 0.66, 0.62] as const)[v] as number;
  const gl = lean(gy) * hw;
  // The puddle's low blob (`sh` under .5 on the round-3 page) has no shine: a pose key, so round 1 keeps its own.
  if (o.noShine) {
    // no shine
  } else if (R > 6) {
    dot(cx + gx * hw + gl, at(gy), P.shine, u * 2, u);
    dot(cx + gx * hw + gl - u, at(gy) + u, P.shine, u, u * 2);
  } else dot(cx + gx * hw + gl, at(gy), P.shine);
  if (R > 12) {
    dot(cx + 0.42 * hw, at(0.14), P.mid, u * 3, 1);
    if (v === 2) {
      for (const [bx, by] of [
        [0.4, 0.62],
        [0.56, 0.36],
        [-0.3, 0.2],
      ] as const) {
        dot(cx + bx * hw, at(by), P.high, u, u);
      }
    }
  }
  // Face (skipped for eye "none", used by the puddle).
  if (eye !== "none") {
    const D = EYE;
    const fy = Math.round(at(S.face + 0.06));
    const ex = Math.max(2, Math.round(hw * 0.34));
    const mid = Math.round(cx + lean(S.face) * hw);
    const look = (
      { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] } as Record<string, number[]>
    )[eye] || [0, 0];
    const lk = big ? 2 : 1;
    const lx = (look[0] as number) * lk;
    const ly = (look[1] as number) * lk;
    for (const s of [-1, 1]) {
      const x0 = s < 0 ? mid - ex - u + 1 : mid + ex;
      const x = x0 + lx;
      const y = fy + ly;
      if (eye === "blink") dot(x - (u > 1 ? 1 : 0), fy + u, P.line, u + (u > 1 ? 2 : 0), u);
      else if (eye === "wide") {
        if (big) {
          dot(x - 1, y - 2, D, u + 2, u * 2 + 4);
          dot(x, y - 1, "#fff", 1, 1);
        } else {
          dot(x, y - 1, D, 2, 4);
          dot(x, y - 1, "#fff", 1, 1);
        }
      } else if (eye === "x") {
        if (big) pat(g, X5, x - 1, y - 1, D);
        else pat(g, X3, x - 1, y, D);
      } else if (eye.startsWith("ring")) {
        const k = +eye.slice(4);
        if (big) pat(g, ring5(k), x - 1, y - 1, D);
        else pat(g, ring3(k), x - 1, y, D);
      } else if (eye === "happy") {
        if (big) pat(g, ["01110", "10001"], x - 1, y, D);
        else pat(g, ["010", "101"], x - 1, y, D);
      } else {
        dot(x, y, D, u, u * 2 + (big ? 1 : 0));
        if (big) dot(x, y, "#fff", 1, 1);
      }
      if (big) dot(x0 + s * u * 2, fy + u * 2 + 1, mix(color, "#ff6f8f", 0.5), u, u);
    }
    const my = fy + u * 2;
    if (big) {
      if (mouth === "smile") {
        dot(mid - u + 1, my, D, u * 2 - 1, 1);
        dot(mid - u, my - 1, D);
        dot(mid + u, my - 1, D);
      } else if (mouth === "o") dot(mid - 1, my - 1, D, 2, 3);
      else if (mouth === "flat") dot(mid - u - 1, my, D, u * 2 + 2, 1);
      else if (mouth === "frown") {
        dot(mid - u + 1, my - 1, D, u * 2 - 1, 1);
        dot(mid - u, my, D);
        dot(mid + u, my, D);
      } else if (mouth === "open") {
        dot(mid - 2, my - 1, D, 4, 3);
        dot(mid - 1, my + 1, "#ff7a96", 2, 1);
      }
    } else if (mouth === "o" || mouth === "open") dot(mid, my, D, 1, 2);
    else if (mouth === "flat") dot(mid - 1, my, D, 2, 1);
    else if (mouth === "frown") {
      dot(mid - 1, my + 1, D, 1, 1);
      dot(mid, my, D, 1, 1);
    }
  }
  if (dis > 0) {
    if (dis >= 1) g.clearRect(0, 0, W, H);
    else {
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          if (((BAYER[y & 3] as readonly number[])[x & 3] as number) / 16 < dis)
            g.clearRect(x, y, 1, 1);
        }
      }
    }
  }
  cache.set(key, g);
  return g;
}

/** Drops cached sprites (tests, a translucency change). */
export function clearSpriteCache(): void {
  cache.clear();
}
