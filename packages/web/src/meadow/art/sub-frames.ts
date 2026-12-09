import { BUILT, type FrameSpec } from "./frames.ts";

/** Animation ids of a subagent slime (AD-86). */
export type SubAnim = "sub-in" | "sub-work" | "sub-silent" | "stuck" | "sub-done" | "sub-err";

export interface SubSpec extends Omit<FrameSpec, "page"> {
  /** Half-width of the parent geometry the page variant is drawn with (`A.R`): 9, or 5 for `stuck`. */
  R: number;
  /** Shift of the kit's ground point inside the cell, so the frame lands at the cell point. */
  anchor: { dx: number; dy: number };
  /**
   * The art page, group id and variant index this is ported from (golden source). `isolate`:
   * the page variant also draws the parent slime and the radius ring, which the golden run drops.
   */
  page: { file: 1 | 2; id: string; variant: number; isolate: boolean };
}

const SICK: readonly [string, number] = ["#7c8a5a", 0.45];

/**
 * The subagent variants built before story 5 (the user's FB-14 picks, plan 2026-12-09), each with the parent's `A.slime` and the parent-centred ring left out: the frame
 * shows only the subagent, standing at the cell point at its last frame (AD-85, AD-86).
 */
export const SUB_BUILT: Record<SubAnim, SubSpec> = {
  // Page 1, `sub-in` variant 1 "Виповзає з тіла": frame 0 stands at the parent (14 px left).
  "sub-in": {
    count: 8,
    fps: 6,
    R: 9,
    anchor: { dx: -14, dy: 0 },
    page: { file: 1, id: "sub-in", variant: 0, isolate: true },
    draw: (A, i) => {
      const k = [0, 0.4, 0.55, 0.7, 0.85, 1, 1, 1][i] as number;
      const ax = A.cx + A.R * ([0.1, 0.15, 0.4, 0.8, 1.15, 1.45, 1.5, 1.5][i] as number);
      const hop = [0, 0, 0.12, 0.25, 0.15, 0, 0.18, 0][i] as number;
      const sr = Math.max(2, Math.round(A.sr * k));
      if (k > 0) {
        A.slime({
          R: sr,
          ax,
          ay: A.gy - (1 - k) * A.R * 0.25,
          dy: hop * 2,
          eye: "wide",
          noShadow: i < 3,
        });
      }
    },
  },
  // Page 1, `sub-work` variant 1 "Кружляє": the subagent's own call, placed at the cell point.
  "sub-work": {
    count: 8,
    fps: 6,
    R: 9,
    anchor: { dx: 0, dy: 0 },
    page: { file: 1, id: "sub-work", variant: 0, isolate: true },
    draw: (A, i) => {
      const a = (i / 8) * Math.PI * 2;
      A.slime({
        R: A.sr,
        ax: A.cx,
        ay: A.gy,
        dy: (i % 2) * 0.35,
        lean: -0.15 * Math.sin(a),
        eye: "open",
      });
    },
  },
  // Page 2, `silent` variant 3 "Пісочний годинник".
  "sub-silent": {
    count: 8,
    fps: 4,
    R: 9,
    anchor: { dx: -14, dy: -2 },
    page: { file: 2, id: "silent", variant: 2, isolate: true },
    draw: (A, i) => {
      const ax = A.cx + A.R * 1.5;
      const ay = A.gy + 2;
      const sd = A.slime({
        R: A.sr,
        ax,
        ay,
        tint: ["#8a8f99", 0.35],
        eye: "up",
        mouth: "flat",
        dy: 0,
      });
      A.fx("hglass", [0, 0, 1, 1, 2, 2, 3, 3][i] as number, sd.x, sd.top - 9);
    },
  },
  // The main `stuck` art (page 1, variant 1) drawn at the subagent's size.
  stuck: {
    count: BUILT.stuck.count,
    fps: BUILT.stuck.fps,
    R: 5,
    anchor: { dx: 0, dy: 0 },
    page: { file: 1, id: "stuck", variant: 0, isolate: false },
    draw: BUILT.stuck.draw,
  },
  // Page 1, `sub-done` variant 2 "Зірочки".
  "sub-done": {
    count: 8,
    fps: 7,
    R: 9,
    anchor: { dx: -13, dy: -2 },
    page: { file: 1, id: "sub-done", variant: 1, isolate: true },
    draw: (A, i) => {
      const ax = A.cx + A.R * 1.4;
      const ay = A.gy + 2;
      if (i < 4) {
        A.slime({
          R: A.sr,
          ax,
          ay,
          dy: i < 3 ? (i % 2) * 0.3 : 0,
          sw: i === 3 ? 1.3 : 1,
          sh: i === 3 ? 0.7 : 1,
          eye: i === 3 ? "blink" : "happy",
        });
      }
      const rad = [0, 0, 0, 0, 5, 9, 13, 0][i] as number;
      if (i >= 4 && i <= 6) {
        for (let k = 0; k < 6; k++) {
          const a = (k / 6) * Math.PI * 2;
          A.fx(
            "spark",
            i === 6 ? 0 : 1,
            ax + Math.cos(a) * rad * 1.5,
            ay - A.sr + Math.sin(a) * rad,
          );
        }
      }
    },
  },
  // Page 1, `sub-err` variant 2 "Падає хворий".
  "sub-err": {
    count: 8,
    fps: 6,
    R: 9,
    anchor: { dx: -13, dy: -2 },
    page: { file: 1, id: "sub-err", variant: 1, isolate: true },
    draw: (A, i) => {
      const ax = A.cx + A.R * 1.4;
      const ay = A.gy + 2;
      const st =
        i < 3
          ? { lean: [-0.15, 0.15, -0.15][i] as number, eye: `ring${i}` }
          : i === 3
            ? { sh: 0.7, sw: 1.2, eye: "x" }
            : { sh: 0.55, sw: 1.35, eye: "x", dis: i === 6 ? 0.5 : i === 7 ? 1 : 0 };
      const s = A.slime({ R: A.sr, ax, ay, tint: SICK, ...st });
      if (i < 3) A.fx("sweat", 0, ax + A.sr * 1.1, s.top + 3 + i * 2);
      if (i >= 3 && i <= 6) A.fx("xmark", 0, ax, s.top - 4 - (i % 2));
    },
  },
};

/** Row order of the subagent atlas (each row has the variants of `art/variants.ts`). */
export const SUB_ORDER: readonly SubAnim[] = [
  "sub-in",
  "sub-work",
  "sub-silent",
  "stuck",
  "sub-done",
  "sub-err",
];
