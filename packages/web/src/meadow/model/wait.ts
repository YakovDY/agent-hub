import type { ThinkPart } from "../art/variants.ts";
import { isWaitStatus, type WaitAnim, type WaitPart } from "../art/wait-frames.ts";
import { playMs, type ShownAnim } from "./anim.ts";
import { fnv1a } from "./prng.ts";

/**
 * The waiting takes of a main slime (FB-54 part 2, rounds 6 and 7) and how their parts follow
 * each other. Presentation only, like the idle variants: the sequence is a pure function of the
 * slime's seed and the frame clock, so a test can assert it, and nothing here touches smoothing
 * (AD-87). The scene owns one `WaitState` per slime showing a wait animation.
 *
 * - shell pool, variant order: fish, watch, sprout, snail (the user's picks);
 * - `wait-monitor`: the spyglass, `wait-wakeup`: the alarm clock.
 *
 * The same state also carries a take that is only a loop with an exit (FB-92): `think` variant 2,
 * the bulb ("bulb"), whose loop is the unlit eye sweep and whose exit, `think-out`, lights the
 * bulb once thinking is over. It has no entry and no cycle.
 */
export type WaitTake = "fish" | "watch" | "sprout" | "snail" | "spyglass" | "alarm" | "bulb";

/** A status animation a `WaitState` can be made for: the waiting ones, and `think` (variant 2 only has an exit). */
export type TakeAnim = WaitAnim | "think";

/** The 0-based variant of `think` that has an exit part: the bulb, page 1 variant 2. */
export const BULB_VARIANT = 1;

/** The takes of the shell pool, by variant (0-based): the row `wait-shell.<n>`. */
export const SHELL_TAKES: readonly WaitTake[] = ["fish", "watch", "sprout", "snail"];

export const takeOf = (anim: TakeAnim, variant: number): WaitTake =>
  anim === "think"
    ? "bulb"
    : anim === "wait-monitor"
      ? "spyglass"
      : anim === "wait-wakeup"
        ? "alarm"
        : (SHELL_TAKES[variant] ?? "fish");

/** The part a take enters with and leaves with, when it has one. */
const ENTRY: Partial<Record<WaitTake, WaitPart>> = {
  spyglass: "wait-monitor-in",
  alarm: "wait-wakeup-in",
};
const EXIT: Partial<Record<WaitTake, WaitPart | ThinkPart>> = {
  spyglass: "wait-monitor-out",
  alarm: "wait-wakeup-out",
  bulb: "think-out",
};

/** Whether a shown status animation (and variant, 0-based) has an exit part to play before the next status shows. */
export const hasExit = (anim: string, variant: number): boolean =>
  anim === "wait-monitor" ||
  anim === "wait-wakeup" ||
  (anim === "think" && variant === BULB_VARIANT);

/** Whether the shown animation gets a `WaitState`: a waiting take, or the bulb (an exit only). */
export const hasTake = (anim: string, variant: number): anim is TakeAnim =>
  isWaitStatus(anim) || hasExit(anim, variant);

/** One part being drawn: the row, its 0-based variant, when it began and when it ends (ms). */
export interface WaitPlay {
  anim: ShownAnim;
  variant: number;
  since: number;
  /** When the part is over and the next one begins; infinity for a loop that never ends. */
  end: number;
}

export type WaitPhase = "entry" | "loop" | "exit";

export interface WaitState {
  take: WaitTake;
  /** The slime's seed for this entry (`<slime id>:wait:<n>`). */
  key: string;
  /** The status animation and variant the state belongs to. */
  anim: TakeAnim;
  variant: number;
  phase: WaitPhase;
  /** Position in the repeating timeline: the cycle and the part inside it. */
  cycle: number;
  step: number;
  /** What is drawn now, instead of the status animation's own row. */
  play: WaitPlay;
  /** Exit only: when it began (ms). */
  exitSince: number;
  /**
   * The bulb only (FB-92): the status left `think` early in the hold, so the loop plays on and
   * the exit begins then (ms), to end with the hold instead of freezing on its last frame.
   */
  exitDue?: number;
}

interface Segment {
  anim: ShownAnim;
  variant: number;
}

/**
 * The parts of one cycle of a take: «Годинник» 1 to 2 nervous loops then one glance; the
 * spyglass 1 to 3 look-around loops then one look at the user. Takes with a single loop have no
 * cycle (`null`). The count is drawn from the seed per cycle.
 */
function cycleOf(take: WaitTake, key: string, cycle: number): Segment[] | null {
  if (take === "watch") {
    const n = 1 + (fnv1a(`${key}:loops:${cycle}`) % 2);
    return [
      ...Array.from({ length: n }, () => ({ anim: "wait-shell" as const, variant: 1 })),
      { anim: "wait-watch-look", variant: 0 },
    ];
  }
  if (take === "spyglass") {
    const n = 1 + (fnv1a(`${key}:loops:${cycle}`) % 3);
    return [
      ...Array.from({ length: n }, () => ({ anim: "wait-monitor" as const, variant: 0 })),
      { anim: "wait-monitor-user", variant: 0 },
    ];
  }
  return null;
}

/** The first parts of a take's repeating timeline, after its entry (tests and the showcase). */
export function waitSequence(take: WaitTake, key: string, parts: number): ShownAnim[] {
  const out: ShownAnim[] = [];
  for (let cycle = 0; out.length < parts; cycle++) {
    const seg = cycleOf(take, key, cycle);
    if (seg === null) return [loopOf(take).anim];
    for (const s of seg) out.push(s.anim);
  }
  return out.slice(0, parts);
}

/** The status animation's own row for a take that has no cycle (a plain loop). */
function loopOf(take: WaitTake, anim?: TakeAnim, variant = 0): Segment {
  if (anim !== undefined) return { anim, variant };
  if (take === "spyglass") return { anim: "wait-monitor", variant: 0 };
  if (take === "alarm") return { anim: "wait-wakeup", variant: 0 };
  return { anim: "wait-shell", variant: Math.max(0, SHELL_TAKES.indexOf(take)) };
}

const play = (seg: Segment, since: number, speed: number, open: boolean): WaitPlay => ({
  anim: seg.anim,
  variant: seg.variant,
  since,
  end: open ? Number.POSITIVE_INFINITY : since + playMs(seg.anim, speed, false, seg.variant),
});

/** The part of the timeline at (`cycle`, `step`), starting at `since`. */
function segmentAt(st: WaitState, since: number, speed: number): WaitPlay {
  const seg = cycleOf(st.take, st.key, st.cycle);
  if (seg === null) return play(loopOf(st.take, st.anim, st.variant), since, speed, true);
  return play(seg[st.step] as Segment, since, speed, false);
}

/**
 * A slime enters a wait animation (after smoothing showed it). `entry` plays the take's entry
 * part first when it has one; otherwise the loop starts at once (a first snapshot or a resync,
 * or an atlas that is not baked yet). `variant` is the pool's pick, 0-based.
 */
export function startWait(
  anim: TakeAnim,
  variant: number,
  key: string,
  since: number,
  entry: boolean,
  speed: number,
): WaitState {
  const take = takeOf(anim, variant);
  const st: WaitState = {
    take,
    key,
    anim,
    variant,
    phase: "loop",
    cycle: 0,
    step: 0,
    play: { anim, variant, since, end: Number.POSITIVE_INFINITY },
    exitSince: Number.NaN,
  };
  const entryPart = ENTRY[take];
  if (entry && entryPart !== undefined) {
    st.phase = "entry";
    st.play = play({ anim: entryPart, variant: 0 }, since, speed, false);
  } else st.play = segmentAt(st, since, speed);
  return st;
}

/** Moves to the part after the one that ended at `at`. */
function next(st: WaitState, at: number, speed: number): void {
  if (st.phase === "entry") {
    st.phase = "loop";
    st.cycle = 0;
    st.step = 0;
  } else {
    const seg = cycleOf(st.take, st.key, st.cycle);
    st.step++;
    if (seg === null || st.step >= seg.length) {
      st.cycle++;
      st.step = 0;
    }
  }
  st.play = segmentAt(st, at, speed);
}

/**
 * Per frame: starts the next part once the current one is over. A part begins exactly where the
 * last one ended, so the frame clock never drifts; a long gap (a hidden tab) skips ahead.
 */
export function advanceWait(st: WaitState, now: number, speed: number): void {
  if (st.phase === "exit") return;
  for (let guard = 0; now >= st.play.end; guard++) {
    if (guard >= 200) {
      st.play = { ...st.play, since: now, end: now + (st.play.end - st.play.since) };
      return;
    }
    next(st, st.play.end, speed);
  }
}

/** How long the exit part of a take plays, ms (0 when it has none). */
export function exitMs(st: WaitState, speed: number): number {
  const part = EXIT[st.take];
  return part === undefined ? 0 : playMs(part, speed);
}

/** The raw status left the wait: plays the exit part, once, holding its last frame. */
export function startExit(st: WaitState, now: number): void {
  const part = EXIT[st.take];
  if (part === undefined) return;
  st.phase = "exit";
  st.exitSince = now;
  st.exitDue = undefined;
  st.play = { anim: part, variant: 0, since: now, end: Number.POSITIVE_INFINITY };
}

/** The raw status came back to the same wait while its exit played: the loop starts afresh. */
export function resumeWait(st: WaitState, now: number, speed: number): void {
  st.phase = "loop";
  st.cycle = 0;
  st.step = 0;
  st.exitSince = Number.NaN;
  st.play = segmentAt(st, now, speed);
}
