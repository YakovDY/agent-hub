import { type MainAnim, STAND_IN } from "../art/frames.ts";

/** Animation frame at `now` for an animation that started at `since`; `end` holds its last frame. */
export function frameAt(anim: MainAnim, since: number, now: number, speed: number): number {
  const def = STAND_IN[anim];
  const n = Math.floor((Math.max(0, now - since) / 1000) * def.fps * speed);
  return anim === "end" ? Math.min(n, def.count - 1) : n % def.count;
}

/** How long `end` plays before the slime leaves, ms. */
export function endDurationMs(speed: number): number {
  const def = STAND_IN.end;
  return (def.count / (def.fps * speed)) * 1000;
}
