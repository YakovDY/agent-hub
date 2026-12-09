import type { FrameSpec } from "./frames.ts";
import type { Kit } from "./kit.ts";
import { WALK_PERIOD, WALK_STEP, type WalkKind } from "./walk.ts";

/**
 * Walk animation ids (FB-30 part 2), a left and a right row each so the eyes and the lean look
 * the way the slime walks: the round-4 `hop` and `creep` takes, and `search-hop`, the hop with
 * the magnifier held ahead (the page's "search on the move"). Main atlases only; the frame is
 * a phase of one walk cycle, not a loop of the clock (the model drives it).
 */
export type WalkAnim =
  | "walk-hop-r"
  | "walk-hop-l"
  | "walk-creep-r"
  | "walk-creep-l"
  | "search-hop-r"
  | "search-hop-l";

export const WALK_FRAMES = 8;

export interface WalkSpec extends Omit<FrameSpec, "page"> {
  kind: WalkKind;
  right: boolean;
  /** The magnifier held ahead (the search hop). */
  mag: boolean;
  /** Round-4 page group and variant (`walk` 0 hop, 1 creep; `search` 0). */
  page: { id: string; variant: number; file: 4 };
}

/** The time into a cycle that frame `i` stands for: the middle of its slice. */
export const sampleTc = (kind: WalkKind, i: number): number =>
  ((i + 0.5) / WALK_FRAMES) * WALK_PERIOD[kind];

/** The page's walking slime at the frame's `tc` (and, for the search hop, its magnifier). */
function draw(A: Kit, s: WalkSpec, i: number): void {
  const st = WALK_STEP[s.kind](sampleTc(s.kind, i));
  const dir = s.right ? 1 : -1;
  A.slime({
    sw: st.sw,
    sh: st.sh,
    dy: st.dy,
    lean: dir * st.lean,
    eye: s.right ? "right" : "left",
    ...(s.mag ? {} : { mouth: "smile" }),
  });
  if (s.mag) A.fx("mag", 0, A.cx + dir * A.R * 1.05, A.gy - A.R * 0.75 - st.dy * A.R);
}

const make = (kind: WalkKind, right: boolean, mag: boolean): WalkSpec => {
  const s: WalkSpec = {
    kind,
    right,
    mag,
    count: WALK_FRAMES,
    fps: WALK_FRAMES / WALK_PERIOD[kind],
    page: { id: mag ? "search" : "walk", variant: kind === "hop" ? 0 : 1, file: 4 },
    draw: (A, i) => draw(A, s, i),
  };
  return s;
};

export const WALK_STAND_IN: Record<WalkAnim, WalkSpec> = {
  "walk-hop-r": make("hop", true, false),
  "walk-hop-l": make("hop", false, false),
  "walk-creep-r": make("creep", true, false),
  "walk-creep-l": make("creep", false, false),
  "search-hop-r": make("hop", true, true),
  "search-hop-l": make("hop", false, true),
};

export const WALK_ORDER: readonly WalkAnim[] = [
  "walk-hop-r",
  "walk-hop-l",
  "walk-creep-r",
  "walk-creep-l",
  "search-hop-r",
  "search-hop-l",
];

export const isWalkAnim = (id: string): id is WalkAnim => Object.hasOwn(WALK_STAND_IN, id);
