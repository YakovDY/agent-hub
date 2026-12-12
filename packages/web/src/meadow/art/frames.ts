import { PAL } from "./fx.ts";
import type { Kit } from "./kit.ts";

/**
 * Animation ids of a main slime (AD-86). The status map never yields `stuck` for a main slime
 * (user, 2026-12-07); its art is kept for subagent slimes (story 2).
 */
export type MainAnim =
  | "think"
  | "write"
  | "search"
  | "run"
  | "call"
  | "idle"
  | "sleep"
  | "stuck"
  | "end"
  | "wait";

export interface FrameSpec {
  count: number;
  fps: number;
  /** The art page's group id and variant index this stand-in is ported from (golden source). */
  page: { id: string; variant: number; file?: 1 | 2 | 3 | 4 | 5 };
  /**
   * The kit offsets the art page's own variant is drawn with when this stand-in is compared with
   * it (golden run): the page's subagent slime at `A.sr`, here at main size, so `sr` is the main
   * radius and the ground point moves to where the page puts that slime. `isolate` drops the
   * page's parent slime, as for the subagent rows.
   */
  pageKit?: { dx: number; dy: number; sr: number; isolate: boolean };
  draw(A: Kit, i: number): void;
}

const w = (i: number, n: number, p = 0): number => Math.sin((i / n + p) * Math.PI * 2);
const SLEEPY: readonly [string, number] = ["#3b4a6b", 0.3];
const COLD: readonly [string, number] = ["#9fd0ff", 0.3];

/**
 * The variants built before story 5, ported verbatim: variant 1 of `slime-animations-1.html` per
 * state (OQ-E05-2), except `run`, which is variant 3 "Термінал" (the user's pick), and `sleep`
 * with the half-size Z. `art/variants.ts` lists them with the other picks (`VARIANTS`); `stuck`
 * is kept for the subagent slime only.
 */
export const BUILT: Record<MainAnim, FrameSpec> = {
  think: {
    count: 6,
    fps: 5,
    page: { id: "think", variant: 0 },
    draw: (A, i) => {
      const d = [0, 1, 2, 3, 2, 1][i] as number;
      const s = A.slime({
        lean: 0.08 * w(i, 6),
        sh: 1 - 0.03 * Math.abs(w(i, 6)),
        eye: "up",
        mouth: "flat",
      });
      A.fx("cloud", d, A.cx + A.R * 0.55, s.top - 8);
    },
  },
  write: {
    count: 6,
    fps: 8,
    page: { id: "write", variant: 0 },
    draw: (A, i) => {
      const L = [2, 6, 10, 14, 10, 6][i] as number;
      const x0 = A.cx + A.R * 0.45;
      const yy = A.gy + 3;
      A.slime({ lean: 0.1, sh: 1 - 0.05 * (i % 2), eye: "right" });
      for (let j = 0; j <= L; j++) A.rect(x0 + j, yy + (j % 4 < 2 ? 0 : 1), 1, 1, PAL.k as string);
      A.fx("pencil", 0, x0 + L + 4, yy - 4);
    },
  },
  search: {
    count: 8,
    fps: 6,
    page: { id: "search", variant: 0 },
    draw: (A, i) => {
      const p = w(i, 8);
      A.slime({ lean: 0.06 * p, eye: p > 0.35 ? "right" : p < -0.35 ? "left" : "open" });
      A.fx("mag", 0, A.cx + p * A.R, A.gy - A.R * 0.75 + Math.abs(p) * 2);
    },
  },
  run: {
    count: 8,
    fps: 5,
    page: { id: "run", variant: 2 },
    draw: (A, i) => {
      A.slime({ dx: -0.3, lean: 0.08, eye: "right" });
      A.fx("term", `${[1, 3, 5, 7, 9, 11, 11, 11][i]},${i % 2}`, A.cx + A.R * 0.95, A.gy - 9);
    },
  },
  call: {
    count: 6,
    fps: 9,
    page: { id: "call", variant: 0 },
    draw: (A, i) => {
      const P = [
        [1.15, 0.85, 0],
        [0.9, 1.12, 0.45],
        [0.95, 1.1, 0.75],
        [0.95, 1.08, 0.45],
        [1.2, 0.8, 0],
        [1, 1, 0],
      ][i] as number[];
      const s = A.slime({
        sw: P[0],
        sh: P[1],
        dy: P[2],
        eye: "wide",
        mouth: "open",
      });
      A.fx("bang", 0, s.x + (i % 2 ? 1 : -1), s.top - 12, 2);
      if (i % 2) {
        A.fx("spark", 1, A.cx - A.R * 1.2, s.top);
        A.fx("spark", 1, A.cx + A.R * 1.2, s.top + 4);
      }
    },
  },
  idle: {
    count: 8,
    fps: 5,
    page: { id: "idle", variant: 0 },
    draw: (A, i) => {
      A.slime({ sh: 1 + 0.04 * w(i, 8), sw: 1 - 0.03 * w(i, 8), eye: i === 6 ? "blink" : "open" });
    },
  },
  sleep: {
    count: 8,
    fps: 4,
    // Round 4 (`slime-animations-4.html`): the same animation with the half-size Z.
    page: { id: "sleep", variant: 1, file: 4 },
    draw: (A, i) => {
      const s = A.slime({ tint: SLEEPY, sh: 1 + 0.05 * w(i, 8), eye: "blink", mouth: "flat" });
      for (let k = 0; k < 3; k++) {
        const age = (i + k * 3) % 8;
        A.fx("z", age >= 4 ? 1 : 0, A.cx + A.R * 0.5 + age * 1.6, s.top + 2 - age * 3.6);
      }
    },
  },
  stuck: {
    count: 6,
    fps: 6,
    page: { id: "stuck", variant: 0 },
    draw: (A, i) => {
      const s = A.slime({
        tint: COLD,
        dx: [0, 0.05, 0, -0.05, 0, 0.05][i],
        eye: `ring${i % 4}`,
        mouth: "flat",
      });
      A.fx("qm", 0, s.x + (i % 2 ? 2 : -2), s.top - 7);
      if (i >= 3) A.fx("sweat", 0, A.cx + A.R * 1.0, s.top + A.R * 0.6 + (i - 3) * 2);
    },
  },
  end: {
    count: 8,
    fps: 6,
    page: { id: "end", variant: 0 },
    draw: (A, i) => {
      const d = [0, 0.12, 0.3, 0.5, 0.7, 0.88, 1, 1][i] as number;
      A.slime({ dis: d, dy: i * 0.02, eye: "happy", mouth: "smile" });
      if (i >= 2 && i <= 6) {
        for (const [dx, k] of [
          [-0.5, 0],
          [0.4, 1],
          [0, 2],
        ] as const) {
          A.fx(
            "spark",
            (i + k) % 2,
            A.cx + dx * A.R,
            A.gy - A.R * (0.6 + (i - 2) * 0.35 + k * 0.3),
          );
        }
      }
    },
  },
  // FB-54: page 2 `silent` variant 3 "Пісочний годинник" (the sub-silent art) at main size: the
  // grey slime looks up with a flat mouth under the hourglass. Drawn at the cell point.
  wait: {
    count: 8,
    fps: 4,
    page: { id: "silent", variant: 2, file: 2 },
    pageKit: { dx: -13.5, dy: -2, sr: 9, isolate: true },
    draw: (A, i) => {
      const sd = A.slime({ tint: ["#8a8f99", 0.35], eye: "up", mouth: "flat", dy: 0 });
      A.fx("hglass", [0, 0, 1, 1, 2, 2, 3, 3][i] as number, sd.x, sd.top - 9);
    },
  },
};

/** Row order of the main atlas (a main slime is never `stuck`: user, 2026-12-07). */
export const ANIM_ORDER: readonly Exclude<MainAnim, "stuck">[] = [
  "think",
  "write",
  "search",
  "run",
  "call",
  "idle",
  "sleep",
  "end",
  "wait",
];
