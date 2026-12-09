import { type MainAnim, STAND_IN } from "../art/frames.ts";
import { SUB_STAND_IN, type SubAnim } from "../art/sub-frames.ts";

/** What a slime can show: a main animation, or (on a subagent slime) a subagent one. */
export type SlimeAnim = MainAnim | SubAnim;

const ENDS: ReadonlySet<SlimeAnim> = new Set(["end", "sub-done", "sub-err"]);
/** Animations that play once and then leave the slime (end of a session or a subagent). */
export const isEnd = (anim: SlimeAnim): boolean => ENDS.has(anim);

const specOf = (anim: SlimeAnim, sub: boolean): { count: number; fps: number } =>
  sub ? SUB_STAND_IN[anim as SubAnim] : STAND_IN[anim as MainAnim];

/**
 * Animation frame at `now` for an animation that started at `since`; ends and `sub-in` hold
 * their last frame. `sub` selects the subagent art (`stuck` exists in both).
 */
export function frameAt(
  anim: SlimeAnim,
  since: number,
  now: number,
  speed: number,
  sub = false,
): number {
  const def = specOf(anim, sub);
  const n = Math.floor((Math.max(0, now - since) / 1000) * def.fps * speed);
  return isEnd(anim) || anim === "sub-in" ? Math.min(n, def.count - 1) : n % def.count;
}

/** How long an animation plays once, ms: `end`, `sub-done`, `sub-err` and `sub-in`. */
export function playMs(anim: SlimeAnim, speed: number, sub = false): number {
  const def = specOf(anim, sub);
  return (def.count / (def.fps * speed)) * 1000;
}

/** How long `end` plays before the slime leaves, ms. */
export function endDurationMs(speed: number): number {
  return playMs("end", speed);
}
