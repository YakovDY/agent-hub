import type { FrameSpec } from "./frames.ts";
import { fxRows } from "./fx.ts";
import { type Kit, shadow } from "./kit.ts";
import { ramp } from "./palette.ts";
import { SHAPES } from "./shapes.ts";

/**
 * The waiting-on-background animations (FB-54 part 2, `slime-animations-6.html` and
 * `slime-animations-7.html`), ported verbatim and drawn through the kit like every other row.
 * Every take carries the small hourglass of the silent subagent above the head. The status map
 * picks a family by the newest background task's kind (AD-86):
 *
 * - `wait-shell`: a pool of four takes, one per variant (row `<anim>.<n>`): «Вудка» (a single
 *   loop), «Годинник» (the nervous loop; its glance is the `wait-watch-look` part), «Паросток»
 *   and «Равлик-кур'єр» (single loops);
 * - `wait-monitor`: «Підзорна труба», the look-around loop with an entry, a look-at-the-user
 *   part and an exit;
 * - `wait-wakeup`: «Будильник», the waiting loop with an entry and an exit.
 *
 * The parts are rows of their own; the meadow model sequences them (`model/wait.ts`).
 */
export type WaitAnim = "wait-shell" | "wait-monitor" | "wait-wakeup";
export type WaitPart =
  | "wait-watch-look"
  | "wait-monitor-in"
  | "wait-monitor-user"
  | "wait-monitor-out"
  | "wait-wakeup-in"
  | "wait-wakeup-out";

export const WAIT_ORDER: readonly WaitAnim[] = ["wait-shell", "wait-monitor", "wait-wakeup"];
export const WAIT_PART_ORDER: readonly WaitPart[] = [
  "wait-watch-look",
  "wait-monitor-in",
  "wait-monitor-user",
  "wait-monitor-out",
  "wait-wakeup-in",
  "wait-wakeup-out",
];

const RR = 9;
type P2 = readonly [number, number];

const w = (i: number, n: number, p = 0): number => Math.sin((i / n + p) * Math.PI * 2);
const sl = (i: number, n: number): number => Math.sin((i / n) * Math.PI * 2);
const sandOf = (i: number, n: number): number => Math.floor((i * 4) / n);

/** The small hourglass above the head; `sand` 0..3 (round 6 counts it from the frame). */
const hg = (A: Kit, s: { topx: number; top: number }, sand: number, ox = 0, oy = 0): void =>
  A.fx(
    "hglass",
    Math.max(0, Math.min(3, sand)),
    s.topx + ox,
    s.top - (A.shape === 3 ? 13 : 9) + oy,
  );
const put = (A: Kit, rows: readonly string[], x: number, y: number): void =>
  A.g.drawImage(fxRows(rows), Math.round(x) - 1, Math.round(y) - 1);
const polar = (x: number, y: number, len: number, deg: number): P2 => [
  x + Math.cos((deg * Math.PI) / 180) * len,
  y - Math.sin((deg * Math.PI) / 180) * len,
];
const mixp = (a: P2, b: P2, k: number): P2 => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
/** Height of the eyes. */
const FY = (A: Kit): number => {
  const S = SHAPES[A.shape] as (typeof SHAPES)[number];
  return A.gy - (S.face + 0.06) * A.R * S.tall;
};

type ColorOf = string | ((t: number, d: number) => string);
/** A rasterised capsule: every pixel whose centre is within r(t)+grow of the segment. */
function capsule(
  A: Kit,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  rf: (t: number) => number,
  grow: number,
  colf: ColorOf,
): void {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const l2 = dx * dx + dy * dy || 1;
  const R = Math.ceil(Math.max(rf(0), rf(1)) + grow + 1);
  for (let y = Math.floor(Math.min(y0, y1)) - R; y <= Math.ceil(Math.max(y0, y1)) + R; y++) {
    for (let x = Math.floor(Math.min(x0, x1)) - R; x <= Math.ceil(Math.max(x0, x1)) + R; x++) {
      const t = Math.max(0, Math.min(1, ((x + 0.5 - x0) * dx + (y + 0.5 - y0) * dy) / l2));
      const d = Math.hypot(x + 0.5 - (x0 + dx * t), y + 0.5 - (y0 + dy * t));
      if (d <= rf(t) + grow) A.rect(x, y, 1, 1, typeof colf === "function" ? colf(t, d) : colf);
    }
  }
}
const handArm = (A: Kit, S: P2, H: P2): void => {
  const b = ramp(A.color);
  capsule(A, S[0], S[1], H[0], H[1], () => 1, 1, b.line);
  capsule(A, S[0], S[1], H[0], H[1], () => 1, 0, b.mid);
};
const handDot = (A: Kit, H: P2, sc: number): void => {
  const b = ramp(A.color);
  const r = 1.8 * sc;
  capsule(A, H[0], H[1], H[0], H[1], () => r, 1, b.line);
  capsule(A, H[0], H[1], H[0], H[1], () => r, 0, b.mid);
  if (sc >= 1) A.rect(Math.round(H[0]) - 1, Math.round(H[1]) - 1, 1, 1, b.high);
};

/** A spec ported from a round-6/7 page: `page.id` names the take or part, variant 0. */
const spec = (
  file: 6 | 7,
  id: string,
  count: number,
  fps: number,
  draw: (A: Kit, i: number) => void,
): FrameSpec => ({ count, fps, page: { id, variant: 0, file }, draw });

// ======== Round 6 take 2 «Вудка»: a puddle, a float that bobs, now and then it leans in. ========
const fish = spec(6, "fishTake", 16, 6, (A, i) => {
  const lean = i >= 11 && i <= 14;
  const bite = i === 12 || i === 13;
  const px = A.cx + 19;
  const py = A.gy + 1;
  for (let y = -3; y <= 3; y++) {
    for (let x = -10; x <= 10; x++) {
      const d = (x / 10) ** 2 + (y / 3.4) ** 2;
      if (d <= 1) {
        A.rect(
          px + x,
          py + y,
          1,
          1,
          d > 0.72 ? "#2f7fd1" : y === -2 && x % 4 === 0 ? "#e9f4ff" : "#8fd3ff",
        );
      }
    }
  }
  const tipx = A.cx + 21;
  const tipy = A.gy - 21;
  const fy = py - 2 + (bite ? 2 : i % 4 < 2 ? 0 : 1);
  A.seg(A.cx + 5, A.gy - 1, tipx, tipy + 1, "#2b1b3d");
  A.seg(A.cx + 5, A.gy - 3, tipx, tipy - 1, "#2b1b3d");
  A.seg(A.cx + 5, A.gy - 2, tipx, tipy, "#8a5a33");
  for (let y = tipy; y < fy; y++) A.rect(tipx, y, 1, 1, "#d6dde3");
  for (const off of [0, 4]) {
    const r = ((i + off) % 8) * 0.95 + 0.5;
    if (r > 1.2) A.ring(tipx, py - 1, r * 1.3, r * 0.45, "#e9f4ff", 1, true);
  }
  A.rect(tipx - 1, fy, 2, 2, "#e5484d");
  A.rect(tipx - 1, fy + 2, 2, 1, "#fff");
  const s = A.slime({
    dx: lean ? -0.28 : -0.55,
    lean: lean ? 0.1 : 0,
    sh: 1 + 0.02 * w(i, 8),
    eye: bite ? "wide" : "right",
    mouth: bite ? "o" : "smile",
  });
  hg(A, s, Math.min(3, Math.floor((i * 4) / 16)));
});

// ======== Round 6 take 3 «Паросток»: a seed becomes a sprout, two leaves, a bud, then resets. ========
const SPROUT: readonly (readonly string[])[] = [
  ["y"],
  ["e", "t"],
  ["e.e", "ete", ".t."],
  ["e...e", "ee.ee", ".ete.", "..t..", "..t.."],
  [".ppp.", "ppypp", ".ppp.", "..t..", "e.t.e", "eetee", "..t..", "..t.."],
];
const STG = [0, 0, 0, 0, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 4, 4, 3, 1, 0];
const sprout = spec(6, "sproutTake", 24, 4, (A, i) => {
  const st = STG[i] as number;
  const bx = A.cx + 16;
  put(A, ["..NNN..", ".NNNNN.", "nnnnnnn"], bx - 3, A.gy - 2);
  const rows = SPROUT[st] as readonly string[];
  put(
    A,
    rows,
    bx - Math.floor((rows[0] as string).length / 2),
    A.gy - 2 - rows.length + (st === 0 ? 1 : 0),
  );
  const s = A.slime({
    dx: -0.4 + 0.1 * w(i, 12),
    lean: 0.06 * w(i, 12),
    sh: 1 + 0.02 * w(i, 6),
    eye: i >= 15 && i <= 18 ? "happy" : st >= 3 ? "up" : "right",
    mouth: "smile",
  });
  hg(A, s, Math.min(3, Math.floor((i * 4) / 24)));
});

// ======== Round 6 take 6 «Равлик-кур'єр»: a snail with a parcel crawls in, the slime watches, it fades. ========
const SNAIL = [
  "....hhhhh...",
  "....hhrhh...",
  "....hhrhh...",
  "....ooooo...",
  "...ooNNNoo..",
  "D..oNooNo...",
  "l..ooNNoo...",
  "lllllllllll.",
];
const snail = spec(6, "snailTake", 24, 4, (A, i) => {
  const k = Math.min(1, i / 21);
  const x = A.cx + 24 - k * 11;
  const al = i < 2 ? 0.35 + 0.3 * i : i >= 21 ? ([0.7, 0.4, 0.15][i - 21] as number) : 1;
  A.g.globalAlpha = al;
  shadow(A.g, x, A.gy, 5);
  put(A, SNAIL, x - 6, A.gy - 8);
  if (i % 2) A.rect(x - 6, A.gy - 1, 1, 1, "#c8b79a");
  A.g.globalAlpha = 1;
  const near = k > 0.6;
  const s = A.slime({
    dx: -0.4 + (near ? 0.08 : 0),
    sh: 1 + 0.02 * sl(i, 12),
    lean: near ? 0.06 : 0.02,
    eye: near && i % 12 < 5 ? "wide" : "right",
    mouth: near ? "smile" : "flat",
  });
  hg(A, s, Math.min(3, Math.floor((i * 4) / 24)));
});

// ======== Round 7 take 1 «Годинник» ========
// A 5x5 wristwatch: dark case, white face, one red hand that ticks.
const watch5 = (A: Kit, x0: number, y0: number, tick: number): void => {
  const x = Math.round(x0);
  const y = Math.round(y0);
  A.rect(x, y, 5, 5, "#2b1b3d");
  A.rect(x + 1, y + 1, 3, 3, "#fff");
  A.rect(x + 2, y + 2, 1, 1, "#2b1b3d");
  const q = [
    [3, 2],
    [3, 3],
    [2, 3],
    [1, 3],
  ][tick % 4] as number[];
  A.rect(x + (q[0] as number), y + (q[1] as number), 1, 1, "#e5484d");
};

// (a) nervous waiting: 40 frames at 8 fps = 5 s; the model plays it 1 to 2 times in a row.
const watchIdle = spec(7, "nervous", 40, 8, (A, i) => {
  const n = 40;
  const tapping = i < 10 || (i >= 16 && i < 28) || i >= 32;
  const tap = tapping && i % 2 ? 1 : 0;
  const dx = tapping ? (i % 4 < 2 ? 0.04 : -0.04) : 0;
  const ln = i >= 16 && i < 28 ? 0.04 * (i % 4 < 2 ? 1 : -1) : 0;
  const eye =
    i >= 10 && i < 16
      ? i < 13
        ? "left"
        : "right"
      : i >= 28 && i < 32
        ? "blink"
        : i % 10 < 4
          ? "right"
          : "open";
  const s = A.slime({
    dx,
    lean: ln,
    sw: 1 + 0.05 * tap,
    sh: (i >= 28 && i < 32 ? 1 - 0.03 * Math.sin(((i - 28) / 4) * Math.PI) : 1) - 0.07 * tap,
    eye,
    mouth: "flat",
  });
  if (i >= 20 && i <= 22) A.fx("sweat", 0, s.topx + A.R * 0.9, s.top + 3 + (i - 20) * 2);
  hg(A, s, sandOf(i, n));
});
// (b) a glance at the watch: a hand grows out of the side, brings the watch up beside the eyes. 24 frames at 8 fps.
const watchLook = spec(7, "watchLook", 24, 8, (A, i) => {
  const n = 24;
  const fy = FY(A);
  const S: P2 = [A.cx + 5, fy + 3];
  const P0: P2 = [A.cx + 11, fy + 4];
  const F: P2 = [A.cx + 7, fy - 1];
  let H: P2 | null = null;
  let sc = 1;
  if (i === 2) {
    H = P0;
    sc = 0.6;
  } else if (i === 3) H = P0;
  else if (i >= 4 && i <= 7) H = mixp(P0, F, (i - 3) / 4);
  else if (i >= 8 && i <= 15) H = F;
  else if (i >= 16 && i <= 19) H = mixp(F, P0, (i - 15) / 4);
  else if (i === 20) {
    H = P0;
    sc = 0.6;
  }
  const near = i >= 5 && i <= 18;
  const hold = i >= 8 && i <= 15;
  if (H) handArm(A, S, H);
  const s = A.slime({
    dx: near ? 0.05 : 0,
    lean: near ? 0.07 : 0,
    eye: hold
      ? i >= 12 && i <= 13
        ? "down"
        : i === 10
          ? "blink"
          : "right"
      : near
        ? "right"
        : "open",
    mouth: i >= 12 && i <= 13 ? "o" : "smile",
    sh: 1 + 0.015 * sl(i, 6),
  });
  if (H) {
    handDot(A, H, sc);
    if (i >= 3 && i <= 19) watch5(A, H[0] - 4, H[1] - 3, hold ? Math.floor((i - 8) / 2) : 0);
  }
  hg(A, s, sandOf(i, n));
});

// ======== Round 7 take 4 «Підзорна труба» ========
// One pose model for every part: tube angle ta, length tl, hand H, eyepiece B, lens turn u.
const BRASS = "#d9a441";
const BRASSD = "#8a6420";
const INK = "#2b1b3d";
const GLASS = "#cfeaf7";
const lnOf = (ta: number): number => ((ta - 35) / 40) * 0.05;
interface SpyPose {
  ta: number;
  tl: number;
  H: P2;
  B: P2;
}
const spyGeo = (A: Kit) => {
  const fy = FY(A);
  return {
    fy,
    S: [A.cx + 5, fy + 3] as P2,
    He: [A.cx + 9, fy + 2] as P2,
    E: [A.cx + 4, fy - 1] as P2,
    C: [A.cx + 5, fy] as P2,
  };
};
/** The whole prop for a pose; the arm goes behind the body, the hand, tube and lens in front of it. */
function drawSpy(A: Kit, P: SpyPose, u: number, eyeState: number): { topx: number; top: number } {
  const g = spyGeo(A);
  const ln = lnOf(P.ta);
  const body = ramp(A.color);
  const sx = g.S[0] + ln * A.R;
  const hx = P.H[0] + ln * A.R;
  const hy = P.H[1];
  capsule(A, sx, g.S[1], hx, hy, () => 1, 1, body.line);
  capsule(A, sx, g.S[1], hx, hy, () => 1, 0, body.mid);
  const s = A.slime({ dx: ln, lean: ln, eye: "open", mouth: "smile" });
  const bx = P.B[0] + ln * A.R;
  const by = P.B[1];
  const T = polar(bx, by, P.tl, P.ta);
  const tx = T[0];
  const ty = T[1];
  const cp: P2 = u > 0 ? mixp([tx, ty], [g.C[0] + ln * A.R, g.C[1]], u * u) : [tx, ty];
  if (P.tl >= 2) {
    // the barrel: eyepiece, body, front bell, with two darker bands and a glass end
    const rf = (t: number): number => (t < 0.22 ? 0.9 : t < 0.78 ? 1.3 : 1.7);
    const cf = (t: number): string =>
      (t > 0.2 && t < 0.3) || (t > 0.7 && t < 0.8) ? BRASSD : BRASS;
    capsule(A, bx, by, tx, ty, rf, 1, INK);
    capsule(A, bx, by, tx, ty, rf, 0, cf);
    if (P.tl >= 6 && u === 0) capsule(A, tx, ty, tx, ty, () => 1, 0, GLASS);
  }
  // the lens over the barrel end, drawn before the hand so the hand can hold its rim
  if (u > 0) {
    const rx = 1.2 + 5.8 * u;
    const ry = 2.5 + 4.5 * u;
    const C: P2 = [Math.round(cp[0]), Math.round(cp[1])];
    const rm = Math.min(rx, ry);
    if (u >= 0.65) {
      capsule(A, C[0] + 2, C[1] + ry - 1, hx + 1, hy + 1, () => 1, 1, INK);
      capsule(A, C[0] + 2, C[1] + ry - 1, hx + 1, hy + 1, () => 1, 0, BRASS);
    }
    for (let y = -8; y <= 8; y++) {
      for (let x = -8; x <= 8; x++) {
        const dn = Math.hypot((x + 0.5) / rx, (y + 0.5) / ry);
        if (dn > 1.02) continue;
        A.rect(
          C[0] + x,
          C[1] + y,
          1,
          1,
          dn > 1 - 1.1 / rm ? INK : dn > 1 - 2.5 / rm ? BRASS : GLASS,
        );
      }
    }
    if (rx >= 5.5) {
      const e = C;
      A.rect(e[0] - 2, e[1] - 1, 5, 3, "#fff");
      if (eyeState === 1) {
        A.rect(e[0] - 1, e[1] - 1, 3, 3, "#1b1030");
        A.rect(e[0], e[1] - 1, 1, 1, "#fff");
      } else {
        A.rect(e[0] - 2, e[1] - 1, 5, 3, GLASS);
        A.rect(e[0] - 2, e[1], 5, 1, "#1b1030");
      }
      A.rect(C[0] - 4, C[1] - 3, 2, 1, "#fff");
    }
  }
  // the hand last, on top of the barrel or the lens rim
  capsule(A, hx, hy, hx, hy, () => 1.8, 1, body.line);
  capsule(A, hx, hy, hx, hy, () => 1.8, 0, body.mid);
  A.rect(Math.round(hx) - 1, Math.round(hy) - 1, 1, 1, body.high);
  return s;
}
const poseAround = (A: Kit, ta: number): SpyPose => {
  const g = spyGeo(A);
  return { ta, tl: 11, H: g.He, B: g.E };
};
const poseEntry = (A: Kit, e: number): SpyPose => {
  const g = spyGeo(A);
  const k = e / 7;
  const S0: P2 = [g.S[0] + 3, g.S[1]];
  const H = mixp(S0, g.He, k);
  return {
    ta: 5 + 15 * k,
    tl: 11 * Math.min(1, e / 4),
    H,
    B: mixp([H[0] + 1, H[1] - 1], g.E, k * k),
  };
};
const spyIn = spec(7, "spyIn", 8, 8, (A, i) => {
  const s = drawSpy(A, poseEntry(A, i), 0, 0);
  if (i >= 3) hg(A, s, 0, -A.R * 0.5);
});
const spyOut = spec(7, "spyOut", 8, 8, (A, i) => {
  const s = drawSpy(A, poseEntry(A, 7 - i), 0, 0);
  if (i < 5) hg(A, s, 3, -A.R * 0.5);
});
// look around: the tube at the right eye sweeps up and back; first and last frame are the same pose.
const TA = [
  20, 22, 26, 32, 40, 50, 60, 68, 72, 72, 66, 56, 46, 36, 28, 22, 16, 10, 8, 10, 13, 16, 18, 20,
];
const spyAround = spec(7, "spyAround", 24, 6, (A, i) => {
  const s = drawSpy(A, poseAround(A, TA[i] as number), 0, 0);
  hg(A, s, sandOf(i, 24), -A.R * 0.5);
});
// look at the user: the tube turns end-on into a lens with a blinking eye, then turns back.
const UU = [
  0.1, 0.22, 0.36, 0.52, 0.68, 0.84, 1, 1, 1, 1, 1, 1, 1, 1, 0.84, 0.68, 0.52, 0.36, 0.22, 0.1,
];
const UEYE = [0, 0, 0, 0, 0, 0, 1, 1, 1, 2, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0];
const spyUser = spec(7, "spyUser", 20, 6, (A, i) => {
  const u = UU[i] as number;
  const P = poseAround(A, 20);
  P.tl = 11 * (1 - u);
  const s = drawSpy(A, P, u, UEYE[i] as number);
  hg(A, s, sandOf(i, 20), -A.R * 0.5);
});

// ======== Round 7 take 5 «Будильник» (half the size of round 6) ========
const CLOCK = (f: number): string[] => [
  f ? "r.....r" : ".r...r.",
  ".BBBBB.",
  "BBwwwBB",
  "BBwwwBB",
  "BBwwwBB",
  ".BBBBB.",
  "D.....D",
];
const clock = (A: Kit, x: number, y: number, tick: number): void => {
  put(A, CLOCK(tick % 2), x, y);
  const o = [
    [0, -1],
    [1, -1],
    [1, 0],
    [1, 1],
    [0, 1],
    [-1, 1],
    [-1, 0],
    [-1, -1],
  ][tick % 8] as number[];
  A.rect(Math.round(x) + 3, Math.round(y) + 3, 1, 1, "#2b1b3d");
  A.rect(
    Math.round(x) + 3 + (o[0] as number),
    Math.round(y) + 3 + (o[1] as number),
    1,
    1,
    "#e5484d",
  );
};
// The slime stands a little to the right, the clock on its left, the nose bubble on its right.
const SLX = 0.4;
const alarmGeom = (A: Kit) => {
  const fy = FY(A);
  return { fy, S: [A.cx + SLX * A.R - RR * 0.85, fy + 4] as P2, CX: A.cx - 14, CY: A.gy - 7 };
};
const alarmIn = spec(7, "alarmStart", 12, 8, (A, i) => {
  const g = alarmGeom(A);
  const air = g.CY - 10;
  const cy = i <= 2 ? air : Math.min(g.CY, air + (i - 2) * 2.5);
  const H: P2 = [g.CX + 8, cy + 3];
  const hand = i <= 8;
  const sc = i === 0 || i === 8 ? 0.6 : 1;
  if (hand) handArm(A, g.S, H);
  const s = A.slime({
    dx: SLX,
    eye: i >= 9 ? "blink" : "right",
    mouth: "smile",
    sh: i === 7 ? 0.97 : 1,
  });
  shadow(A.g, g.CX + 3, A.gy, Math.max(2, 4 - (g.CY - cy) / 4));
  A.g.globalAlpha = i === 0 ? 0.5 : 1;
  clock(A, g.CX, cy, 0);
  A.g.globalAlpha = 1;
  if (hand) handDot(A, H, sc);
  if (i >= 8) hg(A, s, 0);
});
const alarmWait = spec(7, "alarmWait", 24, 4, (A, i) => {
  const n = 24;
  const g = alarmGeom(A);
  const glance = i >= 13 && i <= 16;
  const pop = i === 12;
  const r = [0, 0, 0, 0, 0, 0, 1, 1, 2, 2, 2, 2][i] || 0;
  shadow(A.g, g.CX + 3, A.gy, 4);
  clock(A, g.CX, g.CY, i);
  const s = A.slime({
    dx: SLX,
    sh: (r ? 0.96 : 1) + 0.035 * sl(i, 12),
    sw: 1.03,
    eye: pop ? "open" : glance ? "left" : "blink",
    mouth: r && !pop ? "o" : glance ? "smile" : "flat",
    lean: glance ? -0.08 : 0,
  });
  if (r) A.fx("bub", r, A.cx + SLX * A.R + A.R * 0.95 + r, A.gy - A.R * 0.5);
  if (pop) {
    for (const [dx, dy] of [
      [3, -3],
      [-1, -5],
      [5, 0],
      [1, 3],
    ] as const) {
      A.rect(A.cx + SLX * A.R + A.R * 0.95 + 2 + dx, A.gy - A.R * 0.5 - 1 + dy, 1, 1, "#e9f4ff");
    }
  }
  hg(A, s, sandOf(i, n));
});
const alarmOut = spec(7, "alarmEnd", 12, 8, (A, i) => {
  const g = alarmGeom(A);
  const air = g.CY - 10;
  const cy = i <= 1 ? g.CY : Math.max(air, g.CY - (i - 1) * 2.5);
  const H: P2 = [g.CX + 8, cy + 3];
  const hand = i <= 6;
  const sc = i === 0 || i === 6 ? 0.6 : 1;
  const clk = i <= 6;
  if (hand) handArm(A, g.S, H);
  const s = A.slime({ dx: SLX, eye: i >= 8 ? "open" : "right", mouth: "smile" });
  if (clk) {
    shadow(A.g, g.CX + 3, A.gy, Math.max(2, 4 - (g.CY - cy) / 4));
    A.g.globalAlpha = i === 6 ? 0.5 : 1;
    clock(A, g.CX, cy, 0);
    A.g.globalAlpha = 1;
  }
  if (hand) handDot(A, H, sc);
  if (i < 10) hg(A, s, 3);
});

/**
 * Every spec of the waiting family by animation id: the status ids list their variants (the
 * shell pool in the user's order), the parts one spec each.
 */
export const WAIT_VARIANTS: Record<WaitAnim | WaitPart, FrameSpec[]> = {
  "wait-shell": [fish, watchIdle, sprout, snail],
  "wait-monitor": [spyAround],
  "wait-wakeup": [alarmWait],
  "wait-watch-look": [watchLook],
  "wait-monitor-in": [spyIn],
  "wait-monitor-user": [spyUser],
  "wait-monitor-out": [spyOut],
  "wait-wakeup-in": [alarmIn],
  "wait-wakeup-out": [alarmOut],
};

export const isWaitPart = (id: string): id is WaitPart => WAIT_PART_ORDER.includes(id as WaitPart);
export const isWaitStatus = (id: string): id is WaitAnim => WAIT_ORDER.includes(id as WaitAnim);
/** Whether a row id belongs to the lazily baked `wait` part of an atlas. */
export const isWaitRow = (id: string): boolean => isWaitStatus(id) || isWaitPart(id);
