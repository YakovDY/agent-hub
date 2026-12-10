import { WALK_PERIOD, WALK_STEP, WALK_STRIDE, type WalkKind } from "../art/walk.ts";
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

/** A walk of whole cycles between two ground points, in progress. */
interface Trip {
  from: { x: number; y: number };
  to: { x: number; y: number };
  kind: WalkKind;
  /** A `search` hop: the hop art with the magnifier held ahead. */
  search: boolean;
  /** Whole walk cycles the trip takes, so it ends at the end of a cycle. */
  cycles: number;
  /** Progress 0..1 along the walk. */
  u: number;
}

/** What the art shows of a slime that is walking right now (FB-30 part 2). */
export interface WalkView {
  kind: WalkKind;
  search: boolean;
  /** Walking toward +x. */
  right: boolean;
  /** Position inside the current cycle, 0 (inclusive) to 1 (exclusive). */
  phase: number;
}

interface Walker {
  x: number;
  y: number;
  /** The walk in progress, or null while resting. */
  trip: Trip | null;
  /** Walks begun so far: with the session it seeds the gait of the next one. */
  walks: number;
  sessionId: string;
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

/** Hop or creep for walk number `n` of a session: seeded, so a replay walks the same way. */
const gaitFor = (sessionId: string, n: number): WalkKind =>
  mulberry32(fnv1a(`${sessionId}:gait:${n}`))() < 0.5 ? "hop" : "creep";

const MIN_TRIP_PX = 0.5;

/**
 * Starts a walk from the walker's place to `to`: a `hop` gait (search) hops, a wander picks hop
 * or creep per walk; `keep` carries the gait of a walk that is only re-aimed. A walk too short
 * to see is skipped and the slime rests again.
 */
function startTrip(walker: Walker, to: { x: number; y: number }, gait: Gait, keep?: Trip): void {
  const len = Math.hypot(to.x - walker.x, to.y - walker.y);
  if (len < MIN_TRIP_PX) {
    walker.trip = null;
    walker.rest = restFor(gait, walker.rnd);
    return;
  }
  const search = keep?.search ?? gait === "hop";
  const kind = keep?.kind ?? (search ? "hop" : gaitFor(walker.sessionId, walker.walks++));
  walker.trip = {
    from: { x: walker.x, y: walker.y },
    to: { x: to.x, y: to.y },
    kind,
    search,
    cycles: Math.max(1, Math.round(len / WALK_STRIDE[kind])),
    u: 0,
  };
}

/**
 * Wandering of main slimes (AD-88): while `idle`, rest 1–4 s, then walk at `moveSpeed` (art px/s,
 * the average) toward a seeded random point of the project's region, with a hop or a creep
 * picked at random per walk (FB-30 part 2: it moves by the walk art, `hop` only in the air,
 * `creep` with the stretch and the pull); while `search`, look 1.5–3 s, then hop
 * `HOP_PX` and look again; every other animation, and `moveSpeed` 0, stands still where the slime
 * is (a walk in progress is dropped). A region change re-picks the target inside the new region and the
 * slime walks there. Seeded per session so the same roster moves the same way.
 */
export class Motion {
  readonly #walkers = new Map<string, Walker>();
  #scale: number | null = null;

  /** The walk a slime is in right now, for the art; null while it rests, stands or is held. */
  walk(id: string): WalkView | null {
    const trip = this.#walkers.get(id)?.trip;
    if (trip === null || trip === undefined || this.#held.has(id)) return null;
    const cycle = Math.min(trip.u, 1 - 1e-9) * trip.cycles;
    return {
      kind: trip.kind,
      search: trip.search,
      right: trip.to.x >= trip.from.x,
      phase: cycle - Math.floor(cycle),
    };
  }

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
    walker.trip = null;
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
        const trip = walker.trip;
        if (trip !== null) {
          trip.from = { x: trip.from.x * k, y: trip.from.y * k };
          trip.to = { x: trip.to.x * k, y: trip.to.y * k };
        }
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
          trip: null,
          walks: 0,
          sessionId: slime.sessionId,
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
        walker.trip = null;
      } else if (!inside(region, walker.x, walker.y)) {
        // Its region moved away: a mover walks back, a still slime is put at the nearest point.
        if (gaitOf(slime.anim) === "still") {
          const p = clampTo(region, walker);
          walker.x = p.x;
          walker.y = p.y;
          walker.trip = null;
        } else startTrip(walker, pickIn(region, walker.rnd), gaitOf(slime.anim));
      } else if (walker.trip !== null && !inside(region, walker.trip.to.x, walker.trip.to.y)) {
        const gait = gaitOf(slime.anim);
        if (gait === "still") walker.trip = null;
        else startTrip(walker, clampTo(region, walker.trip.to), gait, walker.trip);
      }
    }
    for (const id of [...this.#walkers.keys()]) if (!keep.has(id)) this.#walkers.delete(id);
  }

  /** One fixed model step of `dt` seconds. */
  step(dt: number, slimes: Iterable<Slime>, layout: Layout, moveSpeed: number): void {
    if (moveSpeed <= 0) {
      for (const walker of this.#walkers.values()) walker.trip = null;
      return;
    }
    for (const slime of slimes) {
      const walker = this.#walkers.get(slime.id);
      const region = layout.regions.get(slime.projectId);
      if (walker === undefined || region === undefined) continue;
      if (this.#held.has(slime.id)) {
        // A hand or a bubble holds it: it stands, and never plays the walk.
        walker.trip = null;
        continue;
      }
      const gait = gaitOf(slime.anim);
      if (gait !== walker.gait) {
        // A new gait starts over: a walk in progress stops where it is (FB-30).
        walker.gait = gait;
        walker.trip = null;
        walker.rest = restFor(gait, walker.rnd);
      }
      if (gait === "still") continue;
      const trip = walker.trip;
      if (trip === null) {
        walker.rest -= dt;
        if (walker.rest <= 0) {
          startTrip(
            walker,
            gait === "hop" ? hopFrom(region, walker, walker.rnd) : pickIn(region, walker.rnd),
            gait,
          );
        }
        continue;
      }
      // Progress by the average speed `moveSpeed`; the walk art says how far along the way it is.
      const len = Math.hypot(trip.to.x - trip.from.x, trip.to.y - trip.from.y);
      trip.u = Math.min(1, trip.u + (moveSpeed * dt) / len);
      if (trip.u >= 1) {
        walker.x = trip.to.x;
        walker.y = trip.to.y;
        walker.trip = null;
        walker.rest = restFor(gait, walker.rnd);
        continue;
      }
      const tc = trip.u * trip.cycles * WALK_PERIOD[trip.kind];
      const f = Math.min(1, WALK_STEP[trip.kind](tc).dist / (trip.cycles * WALK_STRIDE[trip.kind]));
      walker.x = trip.from.x + (trip.to.x - trip.from.x) * f;
      walker.y = trip.from.y + (trip.to.y - trip.from.y) * f;
    }
  }
}
