/**
 * Round-4 walk cycles (`slime-animations-4.html`, `WALKS`), ported verbatim: `step(tc)` gives
 * the distance walked (art px) and the pose at `tc` seconds into a walk at the page's speed of
 * 10 art px/s. The art frames (`walk-frames.ts`) sample the pose; the motion model (`Motion`)
 * takes the distance, so the slime moves exactly as the art does: `hop` only in the air,
 * `creep` with the stretch and the pull.
 */
export type WalkKind = "hop" | "creep";

export interface WalkPose {
  dist: number;
  sw: number;
  sh: number;
  dy: number;
  lean: number;
}

/** The page's `SPEED` (art px/s) and `RR` (the main slime's radius). */
export const WALK_SPEED = 10;
const RR = 9;

const cl = (x: number): number => Math.max(0, Math.min(1, x));
const ss = (x: number): number => {
  const c = cl(x);
  return c * c * (3 - 2 * c);
};
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** Seconds of one hop / one creep pull at the page's speed. */
export const WALK_PERIOD: Record<WalkKind, number> = { hop: 1, creep: 0.75 };
/** Art px covered by one cycle. */
export const WALK_STRIDE: Record<WalkKind, number> = {
  hop: WALK_SPEED,
  creep: WALK_SPEED * 0.75,
};

/** Squash, a small jump forward, land with a squash, a short pause; moves only in the air. */
function hop(tc: number): WalkPose {
  const D = WALK_SPEED;
  const n = Math.floor(tc);
  const ph = tc - n;
  let dist = n * D;
  let sw = 1;
  let sh = 1;
  let dy = 0;
  let lean = 0;
  if (ph < 0.18) {
    const k = ss(ph / 0.18);
    sw = 1 + 0.16 * k;
    sh = 1 - 0.2 * k;
  } else if (ph < 0.62) {
    const a = (ph - 0.18) / 0.44;
    dist += D * (a * 0.6 + 0.4 * ss(a));
    dy = 0.42 * Math.sin(Math.PI * a);
    sw = a < 0.25 ? lerp(1.16, 0.9, ss(a * 4)) : lerp(0.9, 0.96, (a - 0.25) / 0.75);
    sh = a < 0.25 ? lerp(0.8, 1.16, ss(a * 4)) : lerp(1.16, 1.06, (a - 0.25) / 0.75);
    lean = 0.09;
  } else if (ph < 0.8) {
    dist += D;
    const r = (ph - 0.62) / 0.18;
    const s = Math.sin(Math.PI * r);
    sw = lerp(0.96, 1, r) + 0.22 * s;
    sh = lerp(1.06, 1, r) - 0.22 * s;
  } else {
    dist += D;
    sh = 1 + 0.02 * Math.sin(((ph - 0.8) / 0.2) * Math.PI);
  }
  return { dist, sw, sh, dy, lean };
}

/** Inchworm: the front reaches forward while the back stays, then the back catches up. */
function creep(tc: number): WalkPose {
  const P = 0.75;
  const D = WALK_SPEED * P;
  const n = Math.floor(tc / P);
  const ph = (tc - n * P) / P;
  const L0 = 2 * RR;
  const back = ph < 0.5 ? 0 : D * ss((ph - 0.5) / 0.5);
  const front = L0 + (ph < 0.5 ? D * ss(ph / 0.5) : D);
  const c = (back + front) / 2;
  const hw = (front - back) / 2;
  const sw = hw / RR;
  const sh = 1 - 0.55 * (sw - 1) + (ph > 0.5 ? 0.07 * Math.sin((Math.PI * (ph - 0.5)) / 0.5) : 0);
  return { dist: n * D + c - L0 / 2, sw, sh, dy: 0, lean: ph < 0.5 ? 0.12 : 0.04 };
}

export const WALK_STEP: Record<WalkKind, (tc: number) => WalkPose> = { hop, creep };
