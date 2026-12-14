import type { FrameSpec } from "./frames.ts";
import type { Kit } from "./kit.ts";
import { SHAPES } from "./shapes.ts";

/**
 * The yawn before the walk to the dormitory (FB-58 S3, `slime-animations-8.html`, user pick of
 * 2026-12-14): take 1 «Широке позіхання» and take 3 «Клює носом», ported verbatim, 12 frames at
 * 8 fps. The meadow draws one of them at random before a walk of at least 40 art px (once, then
 * holds its last frame). Take 2 «Потягування» was dropped.
 */
const q = (x: number | undefined, n: number): number => Math.round((x || 0) * n) / n;

interface Step {
  sh: number;
  sw: number;
  eye: string;
  om: readonly [number, number] | string;
  lean?: number;
  dx?: number;
  dy?: number;
}
const P = (
  sh: number,
  sw: number,
  eye: string,
  om?: readonly [number, number] | string,
  x: { lean?: number } = {},
): Step => ({ sh, sw, eye, om: om ?? "smile", ...x });

/** A yawn mouth on the face line of the sprite: a dark rectangle (round corners when tall) and a pink tongue. */
function yawnMouth(A: Kit, s: ReturnType<Kit["slime"]>, o: Step, mw: number, mh: number): void {
  const sw = q(o.sw, 20);
  const sh = q(o.sh, 20);
  const ln = q(o.lean, 25);
  const S = SHAPES[A.shape] as (typeof SHAPES)[number];
  const hw = A.R * sw;
  const ht = A.R * S.tall * sh;
  const lean = (hh: number): number => ln * Math.max(0, Math.min(1, hh)) ** 1.6;
  const base = s.H - 2;
  const fy = Math.round(base - (S.face + 0.06) * ht);
  const mid = Math.round((s.W - 1) / 2 + lean(S.face) * hw);
  const x = s.sx + mid - Math.floor(mw / 2);
  const y = s.sy + fy + 2 - 1;
  const D = "#1b1030";
  A.rect(x, y, mw, mh, D);
  if (mh >= 4 && mw >= 3) {
    A.g.clearRect(x, y, 1, 1);
    A.g.clearRect(x + mw - 1, y, 1, 1);
    A.rect(x, y, 1, 1, D);
    A.rect(x + mw - 1, y, 1, 1, D);
  }
  if (mh >= 3) A.rect(x + Math.floor(mw / 2), y + mh - 1, 1, 1, "#ff7a96");
}

const posed = (A: Kit, T: readonly Step[], i: number): ReturnType<Kit["slime"]> => {
  const p = T[i] as Step;
  const mouth = p.om;
  const o = {
    sh: p.sh,
    sw: p.sw,
    lean: p.lean,
    dx: p.dx,
    dy: p.dy,
    eye: p.eye,
    mouth: typeof mouth === "string" ? mouth || "smile" : "none",
  };
  const s = A.slime(o);
  if (typeof mouth !== "string") yawnMouth(A, s, p, mouth[0], mouth[1]);
  return s;
};

// Take 1: wide yawn. The body stretches up 25 % and narrows, eyes squeezed shut, a tall O for three frames, then a settle.
const T1: Step[] = [
  P(1, 1, "open"),
  P(1.06, 0.97, "open", [2, 2]),
  P(1.14, 0.94, "blink", [3, 3]),
  P(1.22, 0.9, "blink", [3, 4]),
  P(1.25, 0.88, "blink", [3, 5]),
  P(1.25, 0.88, "blink", [3, 5]),
  P(1.25, 0.88, "blink", [3, 5]),
  P(1.19, 0.91, "blink", [3, 3]),
  P(0.93, 1.07, "blink", "flat"),
  P(1.04, 0.98, "open", "smile"),
  P(0.99, 1.01, "open", "smile"),
  P(1, 1, "open"),
];
// Take 3: nodding off. Two slow nods with half-lidded eyes, a short yawn, one half-size Z.
const T3: Step[] = [
  P(1, 1, "open"),
  P(0.98, 1.01, "down", "flat", { lean: 0.02 }),
  P(0.93, 1.04, "blink", "flat", { lean: 0.06 }),
  P(1.02, 0.99, "open", "flat"),
  P(0.98, 1.01, "down", "flat", { lean: 0.02 }),
  P(0.91, 1.06, "blink", "flat", { lean: 0.07 }),
  P(1.01, 1, "down", "flat"),
  P(1.1, 0.95, "blink", [3, 3]),
  P(1.1, 0.95, "blink", [3, 4]),
  P(1, 1, "blink", [2, 2]),
  P(0.98, 1, "down", "flat"),
  P(1, 1, "open"),
];
const Z3: Record<number, readonly [number, number, number]> = {
  8: [0, 0, 1],
  9: [1, 1, 1],
  10: [2, 1, 0.5],
};

const wide: FrameSpec = {
  count: 12,
  fps: 8,
  page: { id: "yawnWide", variant: 0, file: 8 },
  draw: (A, i) => {
    posed(A, T1, i);
  },
};
const nod: FrameSpec = {
  count: 12,
  fps: 8,
  page: { id: "yawnNod", variant: 0, file: 8 },
  draw: (A, i) => {
    const s = posed(A, T3, i);
    const z = Z3[i];
    if (!z) return;
    A.g.globalAlpha = z[2];
    A.fx("z", z[1], A.cx + A.R * 0.5 + z[0] * 1.6, s.top + 2 - z[0] * 3.6);
    A.g.globalAlpha = 1;
  },
};

/** The yawn takes, drawn at random per yawn: row `yawn.<n>` (1 «Широке позіхання», 2 «Клює носом»). */
export const YAWN_VARIANTS: FrameSpec[] = [wide, nod];
