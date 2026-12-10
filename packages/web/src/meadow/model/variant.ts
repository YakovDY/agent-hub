import { fnv1a } from "./prng.ts";

/**
 * Which variant of an animation a slime shows (AD-86, OQ-E05-2): drawn from the slime's seeded
 * generator on each entry into the state, kept until the next entry. `entry` is how many times
 * this slime has entered any animation (it grows on every entry, so the same state again draws
 * afresh); `count` is the number of variants the atlas has for it. Returns 0..count-1.
 *
 * This is the one place the choice lives. The user is deciding between this rule and a fixed
 * per-agent "character" (one variant per state for the session's whole life): to switch, replace
 * `entry` with `0` below and every state keeps the variant its first entry drew.
 */
export function pickVariant(id: string, anim: string, entry: number, count: number): number {
  if (count <= 1) return 0;
  return fnv1a(`${id}:${anim}:${entry}`) % count;
}

/** Idle turns (every 2-4 min): the slime's variant turns over after a seeded span. */
export const IDLE_TURN_MS: readonly [number, number] = [120_000, 240_000];

/** The seeded time of the slime's `turn`th idle turn after `from`, ms. */
export function idleTurnAt(
  id: string,
  turn: number,
  from: number,
  span: readonly [number, number] = IDLE_TURN_MS,
): number {
  const [min, max] = span;
  return from + min + (fnv1a(`${id}:idle-turn:${turn}`) % (max - min + 1));
}
