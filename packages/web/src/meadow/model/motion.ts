import type { SlimeAnim } from "./anim.ts";
import type { Layout, Rect } from "./layout.ts";
import { homeIn } from "./layout.ts";
import { fnv1a, mulberry32 } from "./prng.ts";
import type { Slime } from "./scene.ts";

export const REST_MIN_S = 1;
export const REST_MAX_S = 4;
/** `search` looks around this long (seconds) between its short moves. */
export const LOOK_MIN_S = 1.5;
export const LOOK_MAX_S = 3;
/** Length of one `search` hop, art px. */
export const HOP_PX = 20;

/**
 * What a main slime does with its feet during an animation (AD-88, FB-30): `idle` wanders the
 * region, `search` hops a little between looks, everything else stands where it is.
 */
export type Gait = "wander" | "hop" | "still";
export const gaitOf = (anim: SlimeAnim): Gait =>
  anim === "idle" ? "wander" : anim === "search" ? "hop" : "still";

interface Walker {
  x: number;
  y: number;
  /** Where it is walking to, or null while resting. */
  target: { x: number; y: number } | null;
  /** Seconds of rest left (counts down only while it is allowed to move). */
  rest: number;
  /** The gait the target and the rest belong to; a change starts over. */
  gait: Gait;
  rnd: () => number;
}

const inside = (r: Rect, x: number, y: number): boolean =>
  x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;

const pickIn = (r: Rect, rnd: () => number): { x: number; y: number } => ({
  x: r.x + rnd() * r.w,
  y: r.y + rnd() * r.h,
});

const clampTo = (r: Rect, p: { x: number; y: number }): { x: number; y: number } => ({
  x: Math.min(Math.max(p.x, r.x), r.x + r.w),
  y: Math.min(Math.max(p.y, r.y), r.y + r.h),
});

/** A `search` hop: `HOP_PX` in a seeded direction from `from`, kept inside the region. */
const hopFrom = (r: Rect, from: { x: number; y: number }, rnd: () => number) => {
  const a = rnd() * Math.PI * 2;
  return clampTo(r, { x: from.x + Math.cos(a) * HOP_PX, y: from.y + Math.sin(a) * HOP_PX });
};

const restFor = (gait: Gait, rnd: () => number): number =>
  gait === "hop"
    ? LOOK_MIN_S + rnd() * (LOOK_MAX_S - LOOK_MIN_S)
    : REST_MIN_S + rnd() * (REST_MAX_S - REST_MIN_S);

/**
 * Wandering of main slimes (AD-88): while `idle`, rest 1–4 s, then walk at `moveSpeed` (art px/s)
 * toward a seeded random point of the project's region; while `search`, look 1.5–3 s, then hop
 * `HOP_PX` and look again; every other animation, and `moveSpeed` 0, stands still where the slime
 * is (a walk in progress is dropped). A region change re-picks the target inside the new region and the
 * slime walks there. Seeded per session so the same roster moves the same way.
 */
export class Motion {
  readonly #walkers = new Map<string, Walker>();
  #scale: number | null = null;

  position(id: string): { readonly x: number; readonly y: number } | undefined {
    return this.#walkers.get(id);
  }

  /** Slimes a hand or a bubble holds: they stand where they are (story 3). */
  #held: ReadonlySet<string> = new Set();

  /** Replaces the set of held slime ids; a held slime neither wanders nor hops. */
  hold(ids: ReadonlySet<string>): void {
    this.#held = ids;
  }

  /** Puts a slime at a ground point (a dropped slime stays there; wandering resumes from it). */
  place(id: string, x: number, y: number): void {
    const walker = this.#walkers.get(id);
    if (walker === undefined) return;
    walker.x = x;
    walker.y = y;
    walker.target = null;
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
          gait: gaitOf(slime.anim),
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
        // Its region moved away: a mover walks back, a still slime is put at the nearest point.
        if (gaitOf(slime.anim) === "still") {
          const p = clampTo(region, walker);
          walker.x = p.x;
          walker.y = p.y;
          walker.target = null;
        } else walker.target = pickIn(region, walker.rnd);
      } else if (walker.target !== null && !inside(region, walker.target.x, walker.target.y)) {
        walker.target = gaitOf(slime.anim) === "still" ? null : clampTo(region, walker.target);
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
      if (walker === undefined || region === undefined || this.#held.has(slime.id)) continue;
      const gait = gaitOf(slime.anim);
      if (gait !== walker.gait) {
        // A new gait starts over: a walk in progress stops where it is (FB-30).
        walker.gait = gait;
        walker.target = null;
        walker.rest = restFor(gait, walker.rnd);
      }
      if (gait === "still") continue;
      if (walker.target === null) {
        walker.rest -= dt;
        if (walker.rest <= 0) {
          walker.target =
            gait === "hop" ? hopFrom(region, walker, walker.rnd) : pickIn(region, walker.rnd);
        }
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
        walker.rest = restFor(gait, walker.rnd);
      } else {
        walker.x += (dx / d) * stride;
        walker.y += (dy / d) * stride;
      }
    }
  }
}
