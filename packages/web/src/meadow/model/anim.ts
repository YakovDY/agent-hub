import type { MainAnim } from "../art/frames.ts";
import type { GestureAnim } from "../art/gesture-frames.ts";
import type { SubAnim } from "../art/sub-frames.ts";
import { specOf, type ThinkPart } from "../art/variants.ts";
import type { WaitPart } from "../art/wait-frames.ts";

/** What a main slime shows besides its status: the arrival and the tool-error flinch. */
export type MainShown = MainAnim | "appear" | "oops";

/** What a slime can show: a main animation, or (on a subagent slime) a subagent one. */
export type SlimeAnim = MainShown | SubAnim;

const ENDS: ReadonlySet<SlimeAnim> = new Set(["end", "sub-done", "sub-err"]);
/** Animations that play once and then leave the slime (end of a session or a subagent). */
export const isEnd = (anim: SlimeAnim): boolean => ENDS.has(anim);

/**
 * What is drawn for a slime: its status animation, a hand gesture over it (AD-91), or a part of a
 * waiting take (FB-54 part 2: the entry, the glance, the look at the user, the exit).
 */
export type ShownAnim = SlimeAnim | GestureAnim | WaitPart | ThinkPart | "yawn";

/** Animations that play once and hold their last frame. */
const ONCE: ReadonlySet<ShownAnim> = new Set([
  "lift-in",
  "slam",
  "land",
  "appear",
  "oops",
  "yawn",
  "think-out",
  "wait-monitor-in",
  "wait-monitor-out",
  "wait-wakeup-in",
  "wait-wakeup-out",
]);

/** Whether an animation plays once and holds its last frame (every end, `sub-in` and the once-only ones). */
export const holdsLast = (anim: ShownAnim): boolean =>
  isEnd(anim as SlimeAnim) || anim === "sub-in" || ONCE.has(anim);

/** The spec of the shown animation's variant (`variant` is 0-based; a missing one is the first). */
const spec = (anim: ShownAnim, sub: boolean, variant: number): { count: number; fps: number } =>
  specOf(anim, sub, variant) as { count: number; fps: number };

/**
 * Animation frame at `now` for an animation that started at `since`; ends, `sub-in`, `appear`
 * and `oops` hold their last frame. `sub` selects the subagent art (`stuck` exists in both).
 */
export function frameAt(
  anim: ShownAnim,
  since: number,
  now: number,
  speed: number,
  sub = false,
  variant = 0,
): number {
  const def = spec(anim, sub, variant);
  const n = Math.floor((Math.max(0, now - since) / 1000) * def.fps * speed);
  return holdsLast(anim) ? Math.min(n, def.count - 1) : n % def.count;
}

/** How long an animation plays once, ms: `end`, `sub-done`, `sub-err`, `sub-in`, `appear`, `oops`. */
export function playMs(anim: ShownAnim, speed: number, sub = false, variant = 0): number {
  const def = spec(anim, sub, variant);
  return (def.count / (def.fps * speed)) * 1000;
}

/** How long `end` plays before the slime leaves, ms (variant 1). */
export function endDurationMs(speed: number): number {
  return playMs("end", speed);
}
