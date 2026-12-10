import type { FrameSpec } from "./frames.ts";
import type { Kit } from "./kit.ts";

/**
 * Animation ids of the hand gestures (AD-91): the slime in a hand (`lift-in` once, then `lift`),
 * shaken, thrown down (`slam`), settling after a gentle drop (`land`), the dizzy loop that follows a
 * shake (`dizzy`, FB-37), the same dizziness in the hand (`lift-dizzy`: the carry pose with spiral
 * eyes and circling stars, one per lift variant), and its separate ground shadow. Drawn with the kit's `R`, so the same specs serve the main (R 9) and subagent (R 5) atlas.
 */
export type GestureAnim =
  | "lift-in"
  | "lift"
  | "shake"
  | "slam"
  | "land"
  | "dizzy"
  | "lift-dizzy"
  | "shadow";

/** What the golden script forces on the page's own `A.slime` calls for a row. */
export interface ForceKeys {
  dx?: number;
  dy?: number;
  noShadow?: boolean;
}

export interface GestureSpec extends Omit<FrameSpec, "page"> {
  /** Page group id, variant index and the page frame that frame 0 of this row is (page 1 unless `file` says 2 or 5). */
  page: { id: string; variant: number; from: number; file?: 2 | 5 };
  /** Keys forced on every slime call: the pointer gives the held pose its height and path. */
  force?: ForceKeys;
}

const orbit = (i: number, n: number, k: number, rx: number, cyy: number, ry: number) => {
  const a = (i / n + k / 3) * Math.PI * 2;
  return [Math.cos(a) * rx, cyy + Math.sin(a) * ry] as const;
};
const hand = (A: Kit, s: { topx: number; top: number }, closed: boolean): void =>
  A.fx("hand", closed ? 1 : 0, s.topx, s.top - 4, 2);

const cl = (x: number): number => Math.max(0, Math.min(1, x));
const ss = (x: number): number => {
  const t = cl(x);
  return t * t * (3 - 2 * t);
};

/** The keys of one lift variant of page 2: height, stretch, lag lean, bounce, wobble, set-down squash. */
interface LiftKeys {
  H: number;
  dx: number;
  st: number;
  ln: number;
  bn: number;
  wb: number;
  wf: number;
  bf: number;
  sq: number;
  eye: string;
  mouth: string;
}

/**
 * Page 2 `lift(i, n, k)` (`slime-animations-2.html`, picks of 2026-12-07): the hand arrives and
 * grabs, the slime rises, is carried with a lag and a wobble, and is set down. Phases of `u`:
 * grab below .08, rise to .36, carry .38 to .78, down .74 to .86, land .86 to .98.
 */
function lift(A: Kit, i: number, n: number, k: LiftKeys): void {
  const u = i / n;
  const xp = (v0: number): number => {
    const v = (v0 + 1) % 1;
    return k.dx * (ss((v - 0.38) / 0.17) - ss((v - 0.6) / 0.18));
  };
  const Lp = (v0: number): number => {
    const v = (v0 + 1) % 1;
    return k.H * (ss((v - 0.14) / 0.22) - ss((v - 0.74) / 0.12));
  };
  const L = Lp(u);
  const x = xp(u);
  const vr = (Lp(u + 0.02) - Lp(u - 0.02)) / 0.04;
  const lag = xp(u - 0.05) - x;
  const wob = k.wb * Math.sin(u * Math.PI * 2 * k.wf) * (u > 0.36 && u < 0.8 ? 1 : 0);
  const air = cl((L - 0.05) / 0.2);
  const bob =
    k.bn * Math.abs(Math.sin(u * Math.PI * 2 * k.bf)) * air * (u > 0.38 && u < 0.78 ? 1 : 0);
  const down = u > 0.86 && u < 0.98 ? Math.sin((Math.PI * (u - 0.86)) / 0.12) : 0;
  const sh =
    1 +
    k.st * (L / k.H) * 0.6 +
    k.st * Math.abs(vr) * 0.35 -
    k.sq * 0.9 * down +
    (k.wb ? 0.02 * wob * 5 : 0);
  const sw = 1 / Math.sqrt(sh);
  const grab = u > 0.08 && u < 0.9;
  const carried = L > 0.02;
  const s = A.slime({
    dx: x,
    dy: L + bob,
    lean: lag * k.ln * 3 + wob * 0.08,
    sh,
    sw: Math.min(1.45, sw + k.sq * 0.5 * down),
    eye: carried ? k.eye : u > 0.08 && u < 0.18 ? "wide" : "open",
    mouth: carried ? k.mouth : "smile",
    sy: -Math.max(0, L - 0.35),
  });
  const off = u < 0.08 ? -14 * (1 - ss(u / 0.08)) : u > 0.92 ? -18 * ss((u - 0.92) / 0.08) : 0;
  if ((u < 0.9 && u > 0) || u >= 0.9)
    A.fx("hand", grab && u < 0.9 ? 1 : 0, s.topx, s.top - 4 + off, 2);
  if (down > 0.6) for (const sd of [-1, 1]) A.fx("puff", 1, s.x + sd * A.R * 1.15, A.gy - 2);
}

const LIFTS: readonly LiftKeys[] = [
  // 1 "Важке желе"
  {
    H: 0.85,
    dx: 1.1,
    st: 0.3,
    ln: 0.5,
    bn: 0,
    wb: 0.9,
    wf: 3,
    bf: 1,
    sq: 0.4,
    eye: "wide",
    mouth: "o",
  },
  // 2 "Легкий і пружний"
  {
    H: 0.95,
    dx: 1.15,
    st: 0.1,
    ln: 0.3,
    bn: 0.25,
    wb: 0.4,
    wf: 5,
    bf: 4,
    sq: 0.2,
    eye: "happy",
    mouth: "open",
  },
  // 3 "Обережно"
  {
    H: 0.65,
    dx: 0.8,
    st: 0.06,
    ln: 0.15,
    bn: 0,
    wb: 0.15,
    wf: 2,
    bf: 1,
    sq: 0.1,
    eye: "open",
    mouth: "flat",
  },
];

const HELD: ForceKeys = { dx: 0, dy: 0, noShadow: true };
/** Frames of the 24-frame page loop each held row takes: grab and rise, carry (loops), set down. */
const WINDOWS = {
  "lift-in": { from: 0, count: 9 },
  lift: { from: 10, count: 9 },
  land: { from: 20, count: 4 },
} as const;

const liftRows = (id: keyof typeof WINDOWS): GestureSpec[] =>
  LIFTS.map((k, variant) => ({
    count: WINDOWS[id].count,
    fps: 8,
    page: { id: "lift", variant, from: WINDOWS[id].from, file: 2 },
    force: HELD,
    draw: (A, i) => lift(A, WINDOWS[id].from + i, 24, k),
  }));

/** Page `shake` variant 1 "Запаморочення". */
function shaken(A: Kit, p: number): void {
  const dx = p % 2 ? 0.35 : -0.35;
  const cy = A.gy - A.tall * A.R * 0.9;
  const stars = [0, 1, 2].map((k) => orbit(p, 6, k, A.R * 1.1, cy, A.R * 0.3));
  const s = A.slime({ dx, dy: 0.6, lean: dx * 0.5, eye: `ring${p % 4}`, mouth: "o", sy: -0.1 });
  hand(A, s, true);
  for (const [x, y] of stars) A.fx("spark", 1, A.cx + x, y);
}

/** Page `slam` variant 1 "Ляпас і підскок" at page frame `p`. */
function slammed(A: Kit, p: number): void {
  const dy = [1.2, 0.6, 0, 0, 0.55, 0, 0.22, 0][p] as number;
  const sw = [0.92, 0.92, 1.5, 1.28, 0.95, 1.2, 1, 1.04][p] as number;
  const sh = [1.12, 1.12, 0.58, 0.76, 1.1, 0.82, 1, 0.97][p] as number;
  A.slime({
    dy,
    sw,
    sh,
    eye: ["wide", "wide", "blink", "blink", "open", "open", "open", "open"][p] as string,
    mouth: p < 2 ? "o" : p < 4 ? "open" : "smile",
  });
  if (p < 3) A.fx("hand", p === 0 ? 1 : 0, A.cx, A.top(1.12, 1.2) - 4, 2);
  if (p === 2 || p === 3) {
    for (const sd of [-1, 1]) A.fx("puff", 2, A.cx + sd * A.R * (1.75 + 0.3 * (p - 2)), A.gy - 3);
  }
  if (p === 2) A.fx("spark", 2, A.cx, A.gy - 3);
}

/**
 * Page 5 `dizzy` "Зірочки" (FB-37): a slight sway, spiral eyes and three stars circling over the
 * head, small behind it and bright in front; 8 frames, one orbit per loop.
 */
function dizzied(A: Kit, i: number): void {
  const n = 8;
  const sway = Math.sin((i / n) * Math.PI * 2);
  const s = A.slime({
    dx: 0.08 * sway,
    lean: 0.07 * sway,
    sh: 1 - 0.02 * Math.abs(Math.cos((i / n) * Math.PI * 2)),
    eye: `ring${i % 4}`,
    mouth: "o",
  });
  for (let k = 0; k < 3; k++) {
    const a = (i / n + k / 3) * Math.PI * 2;
    A.fx(
      "spark",
      Math.sin(a) > 0 ? 1 : 0,
      s.topx + Math.cos(a) * A.R * 1.05,
      s.top - 2 + Math.sin(a) * A.R * 0.28,
    );
  }
}

/**
 * Page 5 `dizzyair` (FB-37 refinement): the carried pose of lift variant `k` held at its height,
 * wobbling once per loop, with spiral eyes, an "o" mouth and three stars circling the head. 8
 * frames, one wobble and one orbit per loop (the hand lifts it, so the row itself does not rise).
 */
function dizzyLift(A: Kit, i: number, k: LiftKeys): void {
  const n = 8;
  const wob = k.wb * Math.sin((i / n) * Math.PI * 2);
  const sh = 1 + k.st * 0.6 + (k.wb ? 0.1 * wob : 0);
  const s = A.slime({
    lean: wob * 0.08,
    sh,
    sw: 1 / Math.sqrt(sh),
    eye: `ring${i % 4}`,
    mouth: "o",
    sy: -Math.max(0, k.H - 0.35),
  });
  A.fx("hand", 1, s.topx, s.top - 4, 2);
  for (let j = 0; j < 3; j++) {
    const a = (i / n + j / 3) * Math.PI * 2;
    A.fx(
      "spark",
      Math.sin(a) > 0 ? 1 : 0,
      s.topx + Math.cos(a) * A.R * 1.15,
      s.top + 2 + Math.sin(a) * A.R * 0.28,
    );
  }
}

/**
 * The gesture rows: three lift variants of page 2 (the held `lift-in`, the looping `lift` and the
 * set-down `land`, one set per gesture), and `shake` 1 and `slam` 1 of page 1 (FB-14 picks).
 */
export const GESTURE_VARIANTS: Record<GestureAnim, GestureSpec[]> = {
  "lift-in": liftRows("lift-in"),
  lift: liftRows("lift"),
  shake: [
    {
      count: 6,
      fps: 10,
      page: { id: "shake", variant: 0, from: 0 },
      force: { dy: 0, noShadow: true },
      draw: (A, i) => shaken(A, i),
    },
  ],
  slam: [
    {
      count: 8,
      fps: 8,
      page: { id: "slam", variant: 0, from: 0 },
      draw: (A, i) => slammed(A, i),
    },
  ],
  land: liftRows("land"),
  // Page 5 (round 6) `dizzy`: the loop the engine plays for 2 to 5 s after a shake lands.
  dizzy: [
    {
      count: 8,
      fps: 8,
      page: { id: "dizzy", variant: 0, from: 0, file: 5 },
      draw: (A, i) => dizzied(A, i),
    },
  ],
  // Page 5 `dizzyair`: the dizziness of a shake while the slime is still in the hand.
  "lift-dizzy": LIFTS.map((k, variant) => ({
    count: 8,
    fps: 8,
    page: { id: "dizzyair", variant, from: 0, file: 5 },
    force: HELD,
    draw: (A, i) => dizzyLift(A, i, k),
  })),
  // The page's `shadow(g, x, y, r)` at the cell point, radius R: drawn by the bake, no variant.
  shadow: [
    {
      count: 1,
      fps: 1,
      page: { id: "shadow", variant: 0, from: 0 },
      draw: () => {},
    },
  ],
};

export const GESTURE_ORDER: readonly GestureAnim[] = [
  "lift-in",
  "lift",
  "shake",
  "slam",
  "land",
  "dizzy",
  "lift-dizzy",
  "shadow",
];
