import type { FrameSpec } from "./frames.ts";
import { fxSprite } from "./fx.ts";
import { type Kit, shadow } from "./kit.ts";
import { ramp } from "./palette.ts";
import { PixelBuffer } from "./pixels.ts";
import { BAYER } from "./shapes.ts";

/**
 * The appear animations of round 3 (`slime-animations-3.html`, user picks of 2026-12-09): the
 * puddle take 1 "Повільна" and the cloud take 3 "Швидка з тінню". Ported verbatim; the page's
 * own plot height `A.H` is what places the cloud, so the cell's ground row `CELL.gy` must equal
 * `round(0.9 * PLOT_H)` (the cloud sits at `0.17 * PLOT_H`, 10 px, and clears the cell top).
 */
export const PLOT_H = 59;

const cl = (x: number): number => Math.max(0, Math.min(1, x));
const ss = (x: number): number => {
  const t = cl(x);
  return t * t * (3 - 2 * t);
};
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
// Idle bob after the slime has settled.
const settleBob = (i: number): number => 1 + 0.03 * (i % 2);

/** A flat pixel puddle in the project colour: `rx`, `ry` radii, `wob` ripples the rim. */
function puddle(A: Kit, rx: number, ry0: number, wob = 0, ph = 0): void {
  if (rx < 1.2) return;
  const g = A.g;
  const P = ramp(A.color);
  const cx = A.cx;
  const cy = A.gy - 1;
  const ry = Math.max(1, ry0);
  const inn = (x: number, y: number): boolean => {
    const k = 1 + wob * 0.09 * Math.sin(Math.atan2(y, x) * 3 + ph);
    return (x / (rx * k)) ** 2 + (y / (ry * k)) ** 2 <= 1;
  };
  const X = Math.ceil(rx * 1.2);
  const Y = Math.ceil(ry * 1.2) + 1;
  for (let y = -Y; y <= Y; y++) {
    for (let x = -X; x <= X; x++) {
      if (!inn(x, y)) continue;
      const edge = !inn(x - 1, y) || !inn(x + 1, y) || !inn(x, y - 1) || !inn(x, y + 1);
      let col = y < -ry * 0.25 && x < rx * 0.2 ? P.high : y > ry * 0.45 ? P.low : P.mid;
      if (edge) col = P.line;
      g.fillStyle = col;
      g.fillRect(cx + x, cy + y, 1, 1);
    }
  }
  if (rx > 6) {
    g.fillStyle = P.shine;
    g.fillRect(
      Math.round(cx - rx * 0.42),
      Math.round(cy - ry * 0.38),
      Math.max(2, Math.round(rx * 0.2)),
      1,
    );
  }
}

/** A droplet of the project colour (fall or splash). */
function blob(A: Kit, x: number, y: number, big: boolean): void {
  const g = A.g;
  const P = ramp(A.color);
  const w = big ? 3 : 2;
  const h = big ? 4 : 3;
  g.fillStyle = P.line;
  g.fillRect(Math.round(x) - 1, Math.round(y), w + 2, h);
  g.fillRect(Math.round(x), Math.round(y) - 1, w, h + 2);
  g.fillStyle = P.mid;
  g.fillRect(Math.round(x), Math.round(y), w, h);
  g.fillStyle = P.high;
  g.fillRect(Math.round(x), Math.round(y), 1, 1);
}

interface PuddleKeys {
  f: number;
  b: number;
  r: number;
  s: number;
  drops: number;
  rip: number;
  wob: number;
  rx: number;
  over: number;
  spl: number;
}

/** The page's `puddleAppear(i, n, k)`. */
function puddleAppear(A: Kit, i: number, n: number, k: PuddleKeys): void {
  const u = i / n;
  const R = A.R;
  const F = ss(u / k.f);
  const Bk = ss((u - k.b) / (k.r - k.b));
  // Drops falling onto the grass before the puddle exists.
  if (k.drops && u < k.f * 0.55) {
    const L = (k.f * 0.55) / k.drops;
    for (let d = 0; d < k.drops; d++) {
      const t = (u - d * L) / (L * 0.9);
      if (t > 0 && t < 1) {
        blob(
          A,
          A.cx + (d % 2 ? 1 : -1) * R * 0.25 * (d + 1),
          A.gy - R * 1.7 * (1 - t * t) - 2,
          A.R > 12,
        );
      }
    }
  }
  const rx = R * k.rx * lerp(0.18, 1, F) * (u < 0.04 ? 0 : 1) * (1 - ss((u - (k.r - 0.04)) / 0.1));
  const ry = rx * 0.33;
  const pw = u >= k.b ? 1 - Bk * 0.2 : 1;
  if (u > 0.01) puddle(A, rx * pw, ry, k.wob * (1 - Bk), i * 1.3);
  // Ripple rings spreading over the grass while the puddle forms.
  for (let r = 0; r < k.rip; r++) {
    const t = (u - k.f * 0.2 - r * 0.07) / (k.f * 0.7);
    if (t > 0 && t < 1) {
      A.ring(
        A.cx,
        A.gy - 1,
        R * k.rx * (1 + 0.28 * t),
        R * k.rx * 0.33 * (1 + 0.28 * t),
        "#ffffff",
        1,
        true,
        0,
        i,
      );
    }
  }
  // The dome: grows out of the puddle as a low blob, then rises to a full slime; the face comes last.
  if (u >= k.b) {
    const rel = cl((u - k.r) / (k.s - k.r));
    const ovr = u > k.r ? Math.sin(rel * Math.PI) * k.over : 0;
    let sh = lerp(0.14, 1, Bk);
    let sw = lerp(1.5, 1, Bk);
    if (u >= k.r) {
      const sq = Math.sin(rel * Math.PI * 2) * (1 - rel) * 0.5;
      sh = 1 + ovr * 0.9 - sq * 0.1;
      sw = 1 - ovr * 0.35 + sq * 0.1;
    }
    if (rel >= 1 && u >= k.s) {
      sh = settleBob(i);
      sw = 1;
    }
    const face = u < k.r ? "none" : rel < 0.4 ? "none" : rel < 0.7 ? "blink" : "open";
    A.slime({
      sh,
      sw,
      eye: face,
      mouth: face === "open" ? "smile" : "flat",
      noShadow: Bk < 0.35,
      noShine: Math.round(sh * 20) / 20 < 0.5,
    });
    if (k.spl && u < k.r + 0.12) {
      for (let d = 0; d < k.spl; d++) {
        const a = (d - (k.spl - 1) / 2) / (k.spl / 2);
        const t = cl((u - k.b) / (k.r - k.b + 0.12));
        blob(
          A,
          A.cx + a * R * (0.5 + 1.7 * t),
          A.gy - 4 - Math.sin(Math.PI * t) * R * (1.6 - 0.7 * Math.abs(a) + 0.35 * (d % 2)),
          false,
        );
      }
    }
  }
}

const fcache = new Map<string, PixelBuffer>();

/** An effect sprite dissolved through the Bayer matrix (0 whole, 1 gone), cached. */
function fadeFx(name: string, arg: string | number, disIn: number): PixelBuffer {
  const dis = Math.round(cl(disIn) * 8) / 8;
  const key = `${name}|${arg}|${dis}`;
  const hit = fcache.get(key);
  if (hit) return hit;
  const s = fxSprite(name, arg);
  const c = new PixelBuffer(s.width, s.height);
  c.drawImage(s, 0, 0);
  if (dis >= 1) c.clearRect(0, 0, c.width, c.height);
  else if (dis > 0) {
    for (let y = 0; y < c.height; y++) {
      for (let x = 0; x < c.width; x++) {
        if (((BAYER[y & 3] as readonly number[])[x & 3] as number) / 16 < dis)
          c.clearRect(x, y, 1, 1);
      }
    }
  }
  fcache.set(key, c);
  return c;
}

/** The page's `A.cloud`: the fluffy cloud, dissolved by `dis`. */
function cloud(A: Kit, x: number, y: number, s: number, dis: number): void {
  const c = fadeFx("cl2", 0, dis);
  A.g.drawImage(
    c,
    Math.round(x - (c.width * s) / 2),
    Math.round(y - (c.height * s) / 2),
    c.width * s,
    c.height * s,
  );
}

interface CloudKeys {
  f: number;
  d: number;
  l: number;
  s: number;
  o: number;
  ol: number;
  sq: number;
  bn: number;
  sh: number;
  rain: number;
  up?: number;
}

/** The page's `cloudAppear(i, n, k)`; the ground row is the cell's (`round(0.9 * PLOT_H)`). */
function cloudAppear(A: Kit, i: number, n: number, k: CloudKeys): void {
  const u = i / n;
  const big = A.R > 12;
  const s = big ? 2 : 1;
  const gy = A.gy;
  const cy = Math.round(PLOT_H * (big ? 0.15 : 0.17));
  const cx = A.cx;
  const cb = cy + Math.round(5.5 * s);
  const fin = 1 - ss(u / k.f);
  const out = u > k.o ? ss((u - k.o) / k.ol) : 0;
  const dis = Math.max(fin, out);
  const wob = u > k.f && u < k.d ? Math.round(Math.sin(i * 2.2) * 0.6) : 0;
  const T = cl((u - k.d) / (k.l - k.d));
  let ay: number;
  let sh = 1;
  let sw = 1;
  let eye = "open";
  let mouth = "smile";
  const hid = cb + 5;
  if (u < k.d) {
    ay = hid;
    sh = 1.12;
    sw = 0.88;
  } else if (u < k.l) {
    ay = lerp(hid, gy, T * T);
    sh = 1.14;
    sw = 0.88;
    eye = "wide";
    mouth = "o";
  } else {
    const r = (u - k.l) / (k.s - k.l);
    ay = gy;
    if (r < 1) {
      const sq = Math.sin(Math.min(1, r * 1.6) * Math.PI * 0.5) * (1 - r) ** 1.4;
      sh = 1 - k.sq * sq;
      sw = 1 + k.sq * sq * 0.9;
      eye = r < 0.5 ? "blink" : "open";
      mouth = r < 0.5 ? "open" : "smile";
      if (k.bn && r > 0.35 && r < 0.75) {
        ay = gy - Math.sin(((r - 0.35) / 0.4) * Math.PI) * k.bn * A.R;
        sh = 1.06;
        sw = 0.96;
      }
    } else sh = settleBob(i);
  }
  const vis = u >= k.d;
  if (k.sh && u >= k.f * 0.55) {
    const p = u < k.d ? 0.15 : u < k.l ? lerp(0.15, 1, T) : 1;
    shadow(A.g, A.cx, gy, A.R * p);
  } else if (u >= k.l) shadow(A.g, A.cx, gy, A.R);
  if (k.rain && u > k.f * 0.6 && u < k.d) {
    for (let d = 0; d < k.rain; d++) {
      const t = ((((u - k.f * 0.6) / (k.d - k.f * 0.6)) * 2.2 + d / k.rain) % 1) as number;
      A.fx("drop", 0, cx + (d - (k.rain - 1) / 2) * A.R * 0.5, cb + t * (gy - cb - 6));
    }
  }
  if (vis) {
    A.clip(0, cb - 2, A.g.width, A.g.height, () => {
      A.slime({ ay: Math.round(ay), sh, sw, eye, mouth, noShadow: true });
    });
  }
  if (dis < 1)
    cloud(A, cx + wob, cy - (u > k.o ? Math.round(out * (k.up || 0) * A.R * 0.4) : 0), s, dis);
  const r = (u - k.l) / (k.s - k.l);
  if (r >= 0 && r < 0.5) {
    for (const sd of [-1, 1]) A.fx("puff", r < 0.25 ? 2 : 1, A.cx + sd * A.R * (1.4 + r), gy - 3);
  }
  if (r >= 0.1 && r < 0.7) {
    A.fx("spark", r < 0.3 ? 1 : 0, A.cx + (i % 2 ? 1 : -1) * A.R * 1.1, gy - A.R * (1.9 + r * 0.4));
  }
}

/** Round 3: puddle take 1 "Повільна" (24 frames, 8 fps) and cloud take 3 "Швидка з тінню" (16, 10). */
export const APPEAR_VARIANTS: FrameSpec[] = [
  {
    count: 24,
    fps: 8,
    page: { id: "puddle", variant: 0, file: 3 },
    draw: (A, i) =>
      puddleAppear(A, i, 24, {
        f: 0.3,
        b: 0.42,
        r: 0.7,
        s: 0.88,
        drops: 2,
        rip: 2,
        wob: 0.8,
        rx: 1.55,
        over: 0.09,
        spl: 0,
      }),
  },
  {
    count: 16,
    fps: 10,
    page: { id: "cloud", variant: 2, file: 3 },
    draw: (A, i) =>
      cloudAppear(A, i, 16, {
        f: 0.16,
        d: 0.28,
        l: 0.5,
        s: 0.82,
        o: 0.5,
        ol: 0.2,
        sq: 0.22,
        bn: 0.3,
        sh: 1,
        rain: 0,
      }),
  },
];
