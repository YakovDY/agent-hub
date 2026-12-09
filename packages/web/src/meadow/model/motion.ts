import type { MainAnim } from "../art/frames.ts";
import type { Layout, Rect } from "./layout.ts";
import { homeIn } from "./layout.ts";
import { fnv1a, mulberry32 } from "./prng.ts";
import type { Slime } from "./scene.ts";

/** Animations during which a main slime stands still (AD-88). */
const STILL: ReadonlySet<MainAnim> = new Set(["sleep", "call", "end"]);

export const REST_MIN_S = 1;
export const REST_MAX_S = 4;

interface Walker {
  x: number;
  y: number;
  /** Where it is walking to, or null while resting. */
  target: { x: number; y: number } | null;
  /** Seconds of rest left (counts down only while it is allowed to move). */
  rest: number;
  rnd: () => number;
}

const inside = (r: Rect, x: number, y: number): boolean =>
  x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;

const pickIn = (r: Rect, rnd: () => number): { x: number; y: number } => ({
  x: r.x + rnd() * r.w,
  y: r.y + rnd() * r.h,
});

/**
 * Wandering of main slimes (AD-88): rest 1–4 s, then walk at `moveSpeed` (art px/s) toward a
 * seeded random point of the project's region; no movement while `sleep`, `call` or `end` or
 * when `moveSpeed` is 0. A region change re-picks the target inside the new region and the
 * slime walks there. Seeded per session so the same roster moves the same way.
 */
export class Motion {
  readonly #walkers = new Map<string, Walker>();
  #scale: number | null = null;

  position(id: string): { readonly x: number; readonly y: number } | undefined {
    return this.#walkers.get(id);
  }

  /** Adds walkers for new slimes at their homes and drops the rest; call on every relayout. */
  sync(slimes: Iterable<Slime>, layout: Layout): void {
    const keep = new Set<string>();
    if (this.#scale !== null && this.#scale !== layout.scale) {
      // Screen = art px x scale: rescale so slimes keep their screen positions (no jump).
      const k = this.#scale / layout.scale;
      for (const walker of this.#walkers.values()) {
        walker.x *= k;
        walker.y *= k;
        if (walker.target !== null)
          walker.target = { x: walker.target.x * k, y: walker.target.y * k };
      }
    }
    this.#scale = layout.scale;
    for (const slime of slimes) {
      keep.add(slime.id);
      const region = layout.regions.get(slime.projectId);
      if (region === undefined) continue;
      let walker = this.#walkers.get(slime.id);
      if (walker === undefined) {
        const rnd = mulberry32(fnv1a(`${slime.sessionId}:walk`));
        const home = homeIn(region, slime.sessionId);
        walker = {
          x: home.x,
          y: home.y,
          target: null,
          rest: REST_MIN_S + rnd() * (REST_MAX_S - REST_MIN_S),
          rnd,
        };
        this.#walkers.set(slime.id, walker);
      } else if (
        walker.x < 0 ||
        walker.y < 0 ||
        walker.x > layout.width ||
        walker.y > layout.height
      ) {
        // The field shrank under it (a scale change): stand at the nearest point of its region.
        walker.x = Math.min(Math.max(walker.x, region.x), region.x + region.w);
        walker.y = Math.min(Math.max(walker.y, region.y), region.y + region.h);
        walker.target = null;
      } else if (!inside(region, walker.x, walker.y)) {
        walker.target = pickIn(region, walker.rnd);
      } else if (walker.target !== null && !inside(region, walker.target.x, walker.target.y)) {
        walker.target = pickIn(region, walker.rnd);
      }
    }
    for (const id of [...this.#walkers.keys()]) if (!keep.has(id)) this.#walkers.delete(id);
  }

  /** One fixed model step of `dt` seconds. */
  step(dt: number, slimes: Iterable<Slime>, layout: Layout, moveSpeed: number): void {
    if (moveSpeed <= 0) return;
    for (const slime of slimes) {
      const walker = this.#walkers.get(slime.id);
      const region = layout.regions.get(slime.projectId);
      if (walker === undefined || region === undefined || STILL.has(slime.anim)) continue;
      if (walker.target === null) {
        walker.rest -= dt;
        if (walker.rest <= 0) walker.target = pickIn(region, walker.rnd);
        continue;
      }
      const dx = walker.target.x - walker.x;
      const dy = walker.target.y - walker.y;
      const d = Math.hypot(dx, dy);
      const stride = moveSpeed * dt;
      if (d <= stride) {
        walker.x = walker.target.x;
        walker.y = walker.target.y;
        walker.target = null;
        walker.rest = REST_MIN_S + walker.rnd() * (REST_MAX_S - REST_MIN_S);
      } else {
        walker.x += (dx / d) * stride;
        walker.y += (dy / d) * stride;
      }
    }
  }
}
