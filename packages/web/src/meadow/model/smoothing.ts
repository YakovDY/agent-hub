import type { SlimeAnim } from "./anim.ts";

/** The smoothing state of one slime (AD-87). */
export interface Smooth {
  /** The animation shown now. */
  anim: SlimeAnim;
  /** When `anim` started showing (ms). */
  since: number;
  /** The latest raw animation waiting for the hold to end, or null. */
  pending: SlimeAnim | null;
}

/** Animations shown at once, bypassing the hold. */
const URGENT: ReadonlySet<SlimeAnim> = new Set(["call", "end", "sub-done", "sub-err"]);

/** Whether an animation shows at once, bypassing the hold. */
export const isUrgent = (anim: SlimeAnim): boolean => URGENT.has(anim);

/** Shows `anim` now, ignoring the hold (selection waking a sleeper, a finished `sub-in`). */
export function showNow(s: Smooth, anim: SlimeAnim, now: number): void {
  s.anim = anim;
  s.since = now;
  s.pending = null;
}

/**
 * A new raw animation arrives (AD-87): the same as shown clears the pending one; `call`, `end`
 * and the subagent ends show at once; otherwise it shows at once only when the shown animation
 * has been up for `holdMs`, else it waits as `pending` (the latest wins). True when the shown
 * animation changed.
 */
export function applyRaw(s: Smooth, raw: SlimeAnim, now: number, holdMs: number): boolean {
  if (raw === s.anim) {
    s.pending = null;
    return false;
  }
  if (URGENT.has(raw) || now - s.since >= holdMs) {
    showNow(s, raw, now);
    return true;
  }
  s.pending = raw;
  return false;
}

/** Each frame: shows the pending animation once its hold has ended. True when it changed. */
export function tickSmooth(s: Smooth, now: number, holdMs: number): boolean {
  if (s.pending === null || now - s.since < holdMs) return false;
  showNow(s, s.pending, now);
  return true;
}
