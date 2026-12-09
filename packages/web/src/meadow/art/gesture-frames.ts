import type { FrameSpec } from "./frames.ts";
import type { Kit } from "./kit.ts";

/**
 * Animation ids of the hand gestures (AD-91): the slime in a hand (`lift-in` once, then `lift`),
 * shaken, thrown down (`slam`), settling after a gentle drop (`land`), and its separate ground
 * shadow. Drawn with the kit's `R`, so the same specs serve the main (R 9) and subagent (R 5) atlas.
 */
export type GestureAnim = "lift-in" | "lift" | "shake" | "slam" | "land" | "shadow";

/** What the golden script forces on the page's own `A.slime` calls for a row. */
export interface ForceKeys {
  dx?: number;
  dy?: number;
  noShadow?: boolean;
}

export interface GestureSpec extends Omit<FrameSpec, "page"> {
  /** Page 1 group id, variant index and the page frame that frame 0 of this row is. */
  page: { id: string; variant: number; from: number };
  /** Keys forced on every slime call: the pointer gives the held pose its height and path. */
  force?: ForceKeys;
}

const orbit = (i: number, n: number, k: number, rx: number, cyy: number, ry: number) => {
  const a = (i / n + k / 3) * Math.PI * 2;
  return [Math.cos(a) * rx, cyy + Math.sin(a) * ry] as const;
};
const hand = (A: Kit, s: { topx: number; top: number }, closed: boolean): void =>
  A.fx("hand", closed ? 1 : 0, s.topx, s.top - 4, 2);

/** Page `lift` variant 1 "Висить за маківку" at page frame `p`. */
function liftIn(A: Kit, p: number): void {
  const L = [0, 0.35, 0.7, 1, 1, 0.7, 0.35, 0][p] as number;
  const s = A.slime({
    dy: L,
    sh: 1 + 0.1 * L,
    sw: 1 - 0.06 * L,
    eye: L > 0 ? "wide" : "open",
    mouth: L > 0 ? "o" : "smile",
    sy: -Math.max(0, L - 0.5),
  });
  hand(A, s, L > 0);
}

/** Page `lift` variant 2 "Тягнуть убік". */
function lifted(A: Kit, p: number): void {
  const dx = [-0.55, -0.3, 0, 0.3, 0.55, 0.3, 0, -0.3][p] as number;
  const s = A.slime({ dx, dy: 0.45, lean: -dx * 0.3, sw: 0.94, sh: 1.06, eye: "wide", mouth: "o" });
  hand(A, s, true);
}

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

/** Round-1 stand-ins of FB-14's picks: "Lifted 1 + 2 combined", "Shaken 1", "Slammed 1". */
export const GESTURE_STAND_IN: Record<GestureAnim, GestureSpec> = {
  "lift-in": {
    count: 3,
    fps: 6,
    page: { id: "lift", variant: 0, from: 1 },
    force: { dx: 0, dy: 0, noShadow: true },
    draw: (A, i) => liftIn(A, i + 1),
  },
  lift: {
    count: 8,
    fps: 6,
    page: { id: "lift", variant: 1, from: 0 },
    force: { dx: 0, dy: 0, noShadow: true },
    draw: (A, i) => lifted(A, i),
  },
  shake: {
    count: 6,
    fps: 10,
    page: { id: "shake", variant: 0, from: 0 },
    force: { dy: 0, noShadow: true },
    draw: (A, i) => shaken(A, i),
  },
  slam: {
    count: 8,
    fps: 8,
    page: { id: "slam", variant: 0, from: 0 },
    draw: (A, i) => slammed(A, i),
  },
  land: {
    count: 3,
    fps: 8,
    page: { id: "slam", variant: 0, from: 5 },
    draw: (A, i) => slammed(A, i + 5),
  },
  // The page's `shadow(g, x, y, r)` at the cell point, radius R: drawn by the bake, no variant.
  shadow: {
    count: 1,
    fps: 1,
    page: { id: "shadow", variant: 0, from: 0 },
    draw: () => {},
  },
};

export const GESTURE_ORDER: readonly GestureAnim[] = [
  "lift-in",
  "lift",
  "shake",
  "slam",
  "land",
  "shadow",
];
