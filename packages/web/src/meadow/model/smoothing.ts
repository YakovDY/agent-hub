import type { MainAnim } from "../art/frames.ts";

/** The smoothing state of one slime (AD-87). */
export interface Smooth {
  /** The animation shown now. */
  anim: MainAnim;
  /** When `anim` started showing (ms). */
  since: number;
  /** The latest raw animation waiting for the hold to end, or null. */
  pending: MainAnim | null;
}

/** Animations shown at once, bypassing the hold. */
const URGENT: ReadonlySet<MainAnim> = new Set(["call", "end"]);

function show(s: Smooth, anim: MainAnim, now: number): void {
  s.anim = anim;
  s.since = now;
  s.pending = null;
}

/**
 * A new raw animation arrives (AD-87): the same as shown clears the pending one; `call` and
 * `end` show at once; otherwise it shows at once only when the shown animation has been up for
 * `holdMs`, else it waits as `pending` (the latest wins). True when the shown animation changed.
 */
export function applyRaw(s: Smooth, raw: MainAnim, now: number, holdMs: number): boolean {
  if (raw === s.anim) {
    s.pending = null;
    return false;
  }
  if (URGENT.has(raw) || now - s.since >= holdMs) {
    show(s, raw, now);
    return true;
  }
  s.pending = raw;
  return false;
}

/** Each frame: shows the pending animation once its hold has ended. True when it changed. */
export function tickSmooth(s: Smooth, now: number, holdMs: number): boolean {
  if (s.pending === null || now - s.since < holdMs) return false;
  show(s, s.pending, now);
  return true;
}
