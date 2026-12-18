import { APPEAR_VARIANTS } from "./appear-frames.ts";
import { BUILT, type FrameSpec, type MainAnim } from "./frames.ts";
import { GESTURE_VARIANTS, type GestureAnim, type GestureSpec } from "./gesture-frames.ts";
import { SUB_BUILT, type SubAnim, type SubSpec } from "./sub-frames.ts";
import { WAIT_VARIANTS, type WaitPart } from "./wait-frames.ts";
import { YAWN_VARIANTS } from "./yawn-frames.ts";

/**
 * Every variant the user picked (FB-14, rounds 1 to 5, and the waiting takes of rounds 6 and 7), as lists per animation id (AD-85).
 * An entry's position is its variant number minus one: a row id is `<anim>.<n>`. Each spec is
 * ported verbatim from its art page; the golden run checks it against the page's own code.
 * Variants the status map never reaches stay out: `stuck` of a main slime.
 */

/**
 * Animation ids of a main atlas that have variants (the status ones, `appear` and `oops`), and the
 * parts of the waiting takes (FB-54 part 2), which the model sequences (`model/wait.ts`).
 */
export type MainRowAnim =
  | Exclude<MainAnim, "stuck">
  | "appear"
  | "oops"
  | "yawn"
  | ThinkPart
  | WaitPart;

/** The exit part of `think` variant 2 (FB-92): the bulb lights up once thinking is over. */
export type ThinkPart = "think-out";

const w = (i: number, n: number, p = 0): number => Math.sin((i / n + p) * Math.PI * 2);
const co = (i: number, n: number, p = 0): number => Math.cos((i / n + p) * Math.PI * 2);
const cl = (x: number): number => Math.max(0, Math.min(1, x));

// Page 1 `think` variant 2 "Лампочка", split in two (FB-92). While the agent thinks the slime
// sweeps its eyes from side to side under the bulb that is not lit (this loop); when the thinking
// ends, `think-out` lights it. Both halves reuse the frames of the one 8-frame loop the page drew.
const THINK2_EYES = ["left", "left", "left", "up", "right", "right", "right", "up"] as const;
const think2: FrameSpec = {
  count: 8,
  fps: 5,
  page: { id: "think", variant: 1 },
  draw: (A, i) => {
    const s = A.slime({ eye: THINK2_EYES[i], mouth: "flat" });
    A.fx("bulb", 0, A.cx, s.top - 8);
  },
};

// The lit frames of the old loop, in the order the exit plays them: the stretch and hop (5), the
// first spark frame (6), the second (7), then the two sparks again, held on the last.
const THINK_OUT_FRAMES = [5, 6, 7, 6, 7] as const;
// Page 1 `think-out` "Лампочка спалахує" (FB-92): the exit part of `think` variant 2.
const thinkOut: FrameSpec = {
  count: THINK_OUT_FRAMES.length,
  fps: 5,
  page: { id: "think-out", variant: 0 },
  draw: (A, i) => {
    const f = THINK_OUT_FRAMES[i] as number;
    const s = A.slime({ eye: "happy", mouth: "open", sh: 1.08, sw: 0.95, dy: f === 5 ? 0.1 : 0 });
    A.fx("bulb", 1, A.cx, s.top - 8);
    if (f >= 6) {
      for (const [dx, dy] of [
        [-7, -1],
        [7, -1],
        [0, -9],
      ] as const) {
        A.fx("spark", f === 6 ? 0 : 1, A.cx + dx, s.top - 8 + dy);
      }
    }
  },
};

// Page 1 `write` variant 2 "Друкує".
const write2: FrameSpec = {
  count: 6,
  fps: 8,
  page: { id: "write", variant: 1 },
  draw: (A, i) => {
    const s = A.slime({ sh: [1, 0.94, 1, 0.94, 1, 0.96][i], eye: "down", mouth: "open" });
    A.fx("kbd", [0, 3, 7, 2, 9, 5][i] as number, A.cx, A.gy - 1);
    for (let j = 0; j < 3; j++) {
      const age = (i + j * 2) % 6;
      if (age < 5) A.fx("glyph", j, A.cx + (j - 1) * A.R * 0.7, s.top - 3 - age * 2);
    }
  },
};

// Page 1 `search` variant 2 "Нюшить землю" (used for the looks; the hops use the walk art).
const search2: FrameSpec = {
  count: 8,
  fps: 7,
  page: { id: "search", variant: 1 },
  draw: (A, i) => {
    const p = w(i, 8);
    const dir = co(i, 8) >= 0 ? 1 : -1;
    const dx = 0.45 * p;
    const s = A.slime({ dx, dy: (i % 2) * 0.12, lean: 0.12 * dir, eye: "down" });
    if (i % 2) A.fx("puff", 1, A.cx + dx * A.R - dir * A.R * 0.9, A.gy - 1);
    if (i < 4) A.fx("qm", 0, s.x, s.top - 6);
  },
};

// Page 1 `idle` variant 3 "Метелик".
const idle3: FrameSpec = {
  count: 8,
  fps: 6,
  page: { id: "idle", variant: 2 },
  draw: (A, i) => {
    const a = (i / 8) * Math.PI * 2;
    const c = Math.cos(a);
    A.slime({ sh: 1 + 0.02 * w(i, 8), eye: c > 0.3 ? "right" : c < -0.3 ? "left" : "up" });
    A.fx("bfly", i % 2, A.cx + c * A.R * 1.05, A.gy - A.R * 1.3 + Math.sin(2 * a) * A.R * 0.3);
  },
};

const SLEEPY: readonly [string, number] = ["#3b4a6b", 0.3];
// Page 1 `sleep` variant 2 "Бульбашка з носа".
const sleep2: FrameSpec = {
  count: 8,
  fps: 4,
  page: { id: "sleep", variant: 1 },
  draw: (A, i) => {
    const r = [1, 2, 3, 4, 4, 3, 2, 1][i] as number;
    A.slime({ tint: SLEEPY, sh: 0.92 + 0.04 * w(i, 8), sw: 1.06, eye: "blink", mouth: "o" });
    A.fx("bub", r, A.cx + A.R * 0.95 + r, A.gy - A.R * 0.5);
  },
};

// Page 1 `end` variant 2 "Пуф".
const end2: FrameSpec = {
  count: 8,
  fps: 7,
  page: { id: "end", variant: 1 },
  draw: (A, i) => {
    const P = ([
      [1, 1, 0],
      [1.15, 0.8, 0],
      [0.8, 1.25, 0.2],
      [1.5, 0.6, 0],
    ][i] || [1, 1, 0]) as number[];
    if (i < 4) {
      A.slime({
        sw: P[0],
        sh: P[1],
        dy: P[2],
        eye: i === 3 ? "blink" : i === 2 ? "wide" : "open",
        mouth: i === 3 ? "open" : "smile",
      });
    }
    const rad = [0, 0, 0, 5, 10, 15, 0, 0][i] as number;
    if (i >= 3 && i <= 5) {
      for (let k = 0; k < 6; k++) {
        const a = (k / 6) * Math.PI * 2;
        A.fx(
          "spark",
          i === 5 ? 0 : 1,
          A.cx + Math.cos(a) * ((rad * A.R) / 9) * 1.6,
          A.gy - A.tall * A.R * 0.5 + Math.sin(a) * ((rad * A.R) / 9),
        );
      }
    }
    if (i === 6) A.fx("puff", 2, A.cx, A.gy - 3);
  },
};

// Page 1 `end` variant 3 "Летить у небо".
const end3: FrameSpec = {
  count: 8,
  fps: 6,
  page: { id: "end", variant: 2 },
  draw: (A, i) => {
    const k = [1, 0.95, 0.85, 0.75, 0.65, 0.55, 0.45, 0.35][i] as number;
    const d = [0, 0, 0, 0, 0, 0.3, 0.6, 1][i] as number;
    const s = A.slime({
      dy: [0, 0.2, 0.45, 0.8, 1.2, 1.7, 2.3, 3][i],
      sw: k,
      sh: k,
      dis: d,
      eye: "happy",
      mouth: "smile",
    });
    A.fx("spark", i % 2, A.cx - A.R * 0.5, s.y + 4);
    A.fx("spark", (i + 1) % 2, A.cx + A.R * 0.5, s.y + 9);
  },
};

// Round 5 take 3 "Осідає" (the user's pick): shoulders drop, eyes glance down, a small cross blinks once.
const OOPS_REST = { sw: 1, sh: 1, eye: "open", mouth: "smile" } as const;
const OOPS_POSES = [
  OOPS_REST,
  { sw: 1.05, sh: 0.95, lean: 0.04, eye: "down", mouth: "flat" },
  { sw: 1.1, sh: 0.86, lean: 0.05, eye: "down", mouth: "flat" },
  { sw: 1.12, sh: 0.84, lean: 0.06, eye: "down", mouth: "flat" },
  { sw: 1.12, sh: 0.84, lean: 0.06, eye: "down", mouth: "flat" },
  { sw: 1.08, sh: 0.9, lean: 0.03, eye: "down", mouth: "flat" },
  { sw: 1.02, sh: 1.03, lean: 0, eye: "open", mouth: "smile" },
  OOPS_REST,
] as const;
const oops1: FrameSpec = {
  count: 8,
  fps: 10,
  page: { id: "oops", variant: 2, file: 5 },
  draw: (A, i) => {
    const s = A.slime(OOPS_POSES[i]);
    if (i >= 2 && i <= 3) A.fx("xm", 0, s.topx + A.R * 0.9, s.top - 1);
  },
};

/** Variants of the main atlas, in page order. */
export const VARIANTS: Record<MainRowAnim, FrameSpec[]> = {
  think: [BUILT.think, think2],
  write: [BUILT.write, write2],
  search: [BUILT.search, search2],
  run: [BUILT.run],
  call: [BUILT.call],
  idle: [BUILT.idle, idle3],
  sleep: [BUILT.sleep, sleep2],
  end: [BUILT.end, end2, end3],
  appear: APPEAR_VARIANTS,
  oops: [oops1],
  // FB-58 S3: the yawn before the walk to the dormitory (round 8), one take drawn per yawn.
  yawn: YAWN_VARIANTS,
  // FB-92: the bulb lights up when thinking ends (the exit of `think` variant 2).
  "think-out": [thinkOut],
  // FB-54 part 2: the waiting takes (rounds 6 and 7), picked per background task kind.
  "wait-shell": WAIT_VARIANTS["wait-shell"],
  "wait-monitor": WAIT_VARIANTS["wait-monitor"],
  "wait-wakeup": WAIT_VARIANTS["wait-wakeup"],
  "wait-watch-look": WAIT_VARIANTS["wait-watch-look"],
  "wait-monitor-in": WAIT_VARIANTS["wait-monitor-in"],
  "wait-monitor-user": WAIT_VARIANTS["wait-monitor-user"],
  "wait-monitor-out": WAIT_VARIANTS["wait-monitor-out"],
  "wait-wakeup-in": WAIT_VARIANTS["wait-wakeup-in"],
  "wait-wakeup-out": WAIT_VARIANTS["wait-wakeup-out"],
};

// ---- Subagent slimes. The kit's ground point is shifted by `anchor` so the last frame stands at the cell point.

// Page 1 `sub-in` variant 2 "Вистрілює дугою": the parent shoots the subagent in an arc (the parent is not drawn).
const subIn2: SubSpec = {
  count: 8,
  fps: 7,
  R: 9,
  anchor: { dx: -15, dy: 0 },
  page: { file: 1, id: "sub-in", variant: 1, isolate: true },
  draw: (A, i) => {
    const p = cl((i - 1) / 5);
    const ax = A.cx + A.R * (0.1 + 1.6 * p);
    const hs = (1 - p) * A.tall * A.R * 0.7 + 1.5 * A.R * Math.sin(Math.PI * p);
    if (i >= 1) {
      A.slime({
        R: A.sr,
        ax,
        ay: A.gy - hs + (p >= 1 ? 0 : 0),
        sw: i === 6 ? 1.3 : 1,
        sh: i === 6 ? 0.75 : 1,
        eye: "wide",
        noShadow: p < 0.2,
      });
    }
    if (i === 6) for (const sd of [-1, 1]) A.fx("puff", 1, ax + sd * A.sr * 1.1, A.gy - 2);
  },
};

// Page 1 `sub-work` variant 3 "Гусенята": each subagent trots like the page's leader and raises dust.
const subWork3: SubSpec = {
  count: 8,
  fps: 6,
  R: 9,
  anchor: { dx: 0, dy: 0 },
  page: { file: 1, id: "sub-work", variant: 2, isolate: true },
  draw: (A, i) => {
    const a = (i / 8) * Math.PI * 2;
    A.slime({
      R: A.sr,
      ax: A.cx,
      ay: A.gy,
      dy: (i % 2) * 0.3,
      lean: -0.12 * Math.sin(a),
      eye: "open",
    });
    if (i % 2) A.fx("puff", 1, A.cx - Math.cos(a + Math.PI / 2) * 5, A.gy - 1);
  },
};

// Page 1 `stuck` variant 2 "Глітч": the body's bands slip sideways, noise around.
const stuck2: SubSpec = {
  count: 6,
  fps: 6,
  R: 5,
  anchor: { dx: 0, dy: 0 },
  page: { file: 1, id: "stuck", variant: 1, isolate: false },
  draw: (A, i) => {
    const gl = [
      [0, 0, 0, 0],
      [0, 3, 0, 0],
      [0, -3, 2, 0],
      [0, 0, -2, 0],
      [2, 0, 0, -2],
      [0, 0, 0, 0],
    ][i] as number[];
    A.slime({ tint: ["#8a8f99", 0.3], glitch: gl, eye: "x", mouth: "flat" });
    (
      [
        [-1.3, 0.4],
        [1.2, 0.9],
        [-0.9, 1.5],
        [1.4, 1.4],
      ] as const
    ).forEach(([dx, h], k) => {
      if ((i + k) % 3 !== 0) {
        A.rect(A.cx + dx * A.R, A.gy - h * A.R, 2 + (k % 2) * 2, 2, k % 2 ? "#39404a" : "#c5ccd3");
      }
    });
  },
};

// Page 1 `stuck` variant 3 "Тривога": slumps with a sad face, a warning blinks over it.
const stuck3: SubSpec = {
  count: 6,
  fps: 5,
  R: 5,
  anchor: { dx: 0, dy: 0 },
  page: { file: 1, id: "stuck", variant: 2, isolate: false },
  draw: (A, i) => {
    const s = A.slime({
      tint: ["#8a8f99", 0.35],
      sh: 0.84 + 0.02 * w(i, 6),
      sw: 1.1,
      eye: "open",
      mouth: "frown",
      lean: 0.04 * w(i, 6),
    });
    A.fx("warn", 0, s.x, s.top - 6 - (i % 3 === 1 ? 1 : 0));
    A.fx("sweat", 0, A.cx + A.R * 1.0, A.gy - A.R * 0.9 + (i % 3) * 3);
  },
};

// Page 1 `sub-done` variant 1 "Повертається в батька": the art stays at the cell point and shrinks;
// the orbit walks the slime into its parent's centre while it plays (the parent is not drawn).
const subDone1: SubSpec = {
  count: 8,
  fps: 6,
  R: 9,
  anchor: { dx: 0, dy: 0 },
  page: { file: 1, id: "sub-done", variant: 0, isolate: true },
  draw: (A, i) => {
    const k = [1, 1, 0.85, 0.7, 0.55, 0.4, 0, 0][i] as number;
    const sr = Math.max(2, Math.round(A.sr * k));
    if (k > 0) A.slime({ R: sr, ax: A.cx, ay: A.gy, dy: (i % 2) * 0.3, eye: "happy" });
    // The parent's top at that frame (its own squash is the parent's atlas, not drawn here).
    const top = Math.round(A.gy - A.tall * A.R * (i === 6 ? 0.92 : 1));
    if (i === 6) A.fx("spark", 1, A.cx + A.R * 0.6, top + 2);
    if (i === 7) A.fx("spark", 0, A.cx - A.R * 0.5, top + 4);
  },
};

// Page 1 `sub-done` variant 3 "Розчиняється з галочкою".
const subDone3: SubSpec = {
  count: 8,
  fps: 6,
  R: 9,
  anchor: { dx: -13, dy: -2 },
  page: { file: 1, id: "sub-done", variant: 2, isolate: true },
  draw: (A, i) => {
    const ax = A.cx + A.R * 1.4;
    const ay = A.gy + 2;
    const d = [0, 0, 0.12, 0.3, 0.5, 0.7, 0.88, 1][i] as number;
    const s = A.slime({ R: A.sr, ax, ay, dis: d, eye: "happy" });
    if (i >= 1 && i <= 6) A.fx("check", 0, ax, s.top - 5 - i);
  },
};

// Page 1 `sub-err` variant 3 "Роздувається і бабах".
const subErr3: SubSpec = {
  count: 8,
  fps: 6,
  R: 9,
  anchor: { dx: -13, dy: -2 },
  page: { file: 1, id: "sub-err", variant: 2, isolate: true },
  draw: (A, i) => {
    const ax = A.cx + A.R * 1.4;
    const ay = A.gy + 2;
    const m = [1, 1.15, 1.3, 1.45, 1.45][i] as number;
    if (i < 5) {
      const sr = Math.round(A.sr * m);
      const s = A.slime({
        R: sr,
        ax: ax + (i >= 3 && i % 2 ? 1 : 0),
        ay,
        tint: ["#e5484d", [0.1, 0.2, 0.3, 0.45, 0.6][i] as number],
        eye: i < 2 ? "open" : "wide",
        mouth: "o",
      });
      if (i >= 3) A.fx("sweat", 0, ax + sr * 1.1, s.top + 4);
    }
    const rad = ([0, 0, 0, 0, 0, 6, 10, 13][i] as number) * (A.R / 9);
    if (i >= 5) {
      for (let k = 0; k < 5; k++) {
        const a = (k / 5) * Math.PI * 2 + 0.3;
        A.fx(
          "puff",
          i === 5 ? 2 : 1,
          ax + Math.cos(a) * rad * 1.4,
          ay - A.sr * 0.8 + Math.sin(a) * rad,
        );
      }
    }
    if (i === 5) A.fx("xmark", 0, ax, ay - A.sr * 0.8);
  },
};

/** Variants of the subagent atlas, in page order (`stuck` and the others). */
export const SUB_VARIANTS: Record<SubAnim, SubSpec[]> = {
  "sub-in": [SUB_BUILT["sub-in"], subIn2],
  "sub-work": [SUB_BUILT["sub-work"], subWork3],
  "sub-silent": [SUB_BUILT["sub-silent"]],
  stuck: [SUB_BUILT.stuck, stuck2, stuck3],
  "sub-done": [subDone1, SUB_BUILT["sub-done"], subDone3],
  "sub-err": [SUB_BUILT["sub-err"], subErr3],
};

export type VariantAnim = MainRowAnim | SubAnim | GestureAnim;

/** The number of variants of an animation in the atlas kind that shows it. */
export function variantCount(anim: string, sub: boolean): number {
  if (Object.hasOwn(GESTURE_VARIANTS, anim)) return GESTURE_VARIANTS[anim as GestureAnim].length;
  if (sub) return (SUB_VARIANTS[anim as SubAnim] ?? []).length || 1;
  return (VARIANTS[anim as MainRowAnim] ?? []).length || 1;
}

/** The spec of one variant (`index` is 0-based), main, sub or gesture. */
export function specOf(
  anim: string,
  sub: boolean,
  index = 0,
): FrameSpec | SubSpec | GestureSpec | undefined {
  if (Object.hasOwn(GESTURE_VARIANTS, anim)) {
    const list = GESTURE_VARIANTS[anim as GestureAnim];
    return list[Math.min(index, list.length - 1)];
  }
  const list = sub ? SUB_VARIANTS[anim as SubAnim] : VARIANTS[anim as MainRowAnim];
  return list?.[Math.min(index, list.length - 1)];
}
