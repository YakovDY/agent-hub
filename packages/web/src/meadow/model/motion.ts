import { WALK_PERIOD, WALK_STEP, WALK_STRIDE, type WalkKind } from "../art/walk.ts";
import type { SlimeAnim } from "./anim.ts";
import type { Dormitory, Pt } from "./dormitory.ts";
import type { Layout, Rect } from "./layout.ts";
import { homeIn } from "./layout.ts";
import { fnv1a, mulberry32 } from "./prng.ts";
import type { DormState, Slime } from "./scene.ts";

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
export type Gait = "wander" | "hop" | "still" | "gather";
/**
 * A slime in the dormitory (FB-58) walks only on its two one-off trips (`gather`) and otherwise
 * stands where it is, also while it shows `idle` because it is selected; one that is not in the
 * pile has the gait of its animation.
 */
export const gaitOf = (anim: SlimeAnim, dorm?: Pick<DormState, "phase">): Gait => {
  if (dorm !== undefined) {
    return dorm.phase === "gather" || dorm.phase === "leave" ? "gather" : "still";
  }
  return anim === "idle" ? "wander" : anim === "search" ? "hop" : "still";
};

/** The seconds a far gather walk takes to fade out, and again to fade in (FB-58 D5). */
export const GATHER_FADE_S = 0.3;

/** What the dormitory trips need besides the slimes (FB-58). */
export interface GatherParams {
  dorm: Dormitory;
  /** `gatherSpeedFactor`: a gather or leave walk goes `moveSpeed` times this. */
  factor: number;
  /** `gatherMaxWalk`, art px: a farther walk fades and reappears this far from the slot. */
  maxWalk: number;
  /** Reduced motion: the trips become fades, as at `moveSpeed` 0. */
  reduced: boolean;
  /** The engine clock, ms (a slime that arrives restarts its sleep frames). */
  now: number;
}

/** A fade of a slime that skips a walk: out where it stands, then in at `to`. */
interface Fade {
  stage: "out" | "in";
  t: number;
  to: Pt;
  /** What follows the fade-in: the rest of the walk to `target`, or the arrival. */
  after: "walk" | "arrive";
}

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
  /** A dormitory fade in progress (a far gather walk, or `moveSpeed` 0). */
  fade: Fade | null;
  /** The last step ran a dormitory trip: when it stops, the walker starts over. */
  dormActive: boolean;
  /** The slot point the gather trip or fade in progress aims for (a relayout keeps it when unmoved). */
  dormTarget: Pt | null;
  /** Which dormitory trip the trip or fade in progress belongs to. */
  dormKind: "gather" | "leave" | null;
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

  /** The draw alpha of a dormitory fade (1 when none runs). */
  alpha(id: string): number {
    const fade = this.#walkers.get(id)?.fade;
    if (fade === null || fade === undefined) return 1;
    const k = Math.min(1, fade.t / GATHER_FADE_S);
    return fade.stage === "out" ? 1 - k : k;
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
  sync(slimes: Iterable<Slime>, layout: Layout, dorm?: Dormitory): void {
    const keep = new Set<string>();
    if (this.#scale !== null && this.#scale !== layout.scale) {
      // Screen = art px x scale: rescale so slimes keep their screen positions (no jump).
      const k = this.#scale / layout.scale;
      for (const walker of this.#walkers.values()) {
        walker.x *= k;
        walker.y *= k;
        if (walker.dormTarget !== null) {
          walker.dormTarget = { x: walker.dormTarget.x * k, y: walker.dormTarget.y * k };
        }
        if (walker.fade !== null) {
          walker.fade.to = { x: walker.fade.to.x * k, y: walker.fade.to.y * k };
        }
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
        // A slime that arrives asleep into the pile stands in its slot.
        const slot = slime.dorm?.phase === "rest" ? (dorm?.pointOf(slime.id) ?? null) : null;
        const home = slot ?? homeIn(region, slime.sessionId);
        walker = {
          x: home.x,
          y: home.y,
          trip: null,
          walks: 0,
          sessionId: slime.sessionId,
          rest: REST_MIN_S + rnd() * (REST_MAX_S - REST_MIN_S),
          gait: gaitOf(slime.anim, slime.dorm),
          rnd,
          fade: null,
          dormActive: false,
          dormTarget: null,
          dormKind: null,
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
        if (gaitOf(slime.anim, slime.dorm) === "still") {
          const p = clampTo(region, walker);
          walker.x = p.x;
          walker.y = p.y;
          walker.trip = null;
        } else if (slime.dorm === undefined) {
          startTrip(walker, pickIn(region, walker.rnd), gaitOf(slime.anim));
        }
      } else if (walker.trip !== null && !inside(region, walker.trip.to.x, walker.trip.to.y)) {
        const gait = gaitOf(slime.anim, slime.dorm);
        if (gait === "still" || gait === "gather") walker.trip = null;
        else startTrip(walker, clampTo(region, walker.trip.to), gait, walker.trip);
      }
      this.#resync(slime, walker, dorm);
    }
    for (const id of [...this.#walkers.keys()]) if (!keep.has(id)) this.#walkers.delete(id);
  }

  /**
   * After a relayout the pile has moved with the field: a resting member stands at its slot's new
   * point, and a member on a trip starts it over from where it is (the target moved).
   */
  #resync(slime: Slime, walker: Walker, dorm?: Dormitory): void {
    const phase = slime.dorm?.phase;
    if (phase === "rest") {
      const p = dorm?.pointOf(slime.id) ?? null;
      if (p !== null) {
        walker.x = p.x;
        walker.y = p.y;
      }
      walker.trip = null;
      walker.fade = null;
      walker.dormTarget = null;
    } else if (phase === "gather") {
      // The pile moved with the field: a walk to the old point starts over toward the new one.
      const p = dorm?.pointOf(slime.id) ?? null;
      const t = walker.dormTarget;
      if (p === null || t === null || Math.hypot(p.x - t.x, p.y - t.y) >= MIN_TRIP_PX) {
        walker.trip = null;
        walker.fade = null;
        walker.dormTarget = null;
      }
    }
  }

  /** One fixed model step of `dt` seconds. */
  step(
    dt: number,
    slimes: Iterable<Slime>,
    layout: Layout,
    moveSpeed: number,
    gather?: GatherParams,
  ): void {
    for (const slime of slimes) {
      const walker = this.#walkers.get(slime.id);
      const region = layout.regions.get(slime.projectId);
      if (walker === undefined || region === undefined) continue;
      if (this.#held.has(slime.id)) {
        // A hand or a bubble holds it: it stands, and never plays the walk.
        walker.trip = null;
        walker.fade = null;
        continue;
      }
      const ds = slime.dorm;
      if (gather !== undefined && (ds?.phase === "gather" || ds?.phase === "leave")) {
        this.#stepDorm(dt, slime, ds, walker, region, moveSpeed, gather);
        continue;
      }
      if (walker.dormActive) {
        // The trip was cancelled (the status moved on): stand where it is, then carry on.
        walker.dormActive = false;
        walker.dormKind = null;
        walker.trip = null;
        walker.fade = null;
      }
      if (moveSpeed <= 0) {
        walker.trip = null;
        continue;
      }
      const gait = gaitOf(slime.anim, ds);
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
      this.#place(walker, trip);
    }
  }

  /** The walker's point along its trip, by the walk art's distance curve. */
  #place(walker: Walker, trip: Trip): void {
    const tc = trip.u * trip.cycles * WALK_PERIOD[trip.kind];
    const f = Math.min(1, WALK_STEP[trip.kind](tc).dist / (trip.cycles * WALK_STRIDE[trip.kind]));
    walker.x = trip.from.x + (trip.to.x - trip.from.x) * f;
    walker.y = trip.from.y + (trip.to.y - trip.from.y) * f;
  }

  /**
   * A dormitory trip (FB-58): the gather walk to the slot, or the leave walk out of the pile
   * after waking. At `moveSpeed × factor`; a gather walk beyond `maxWalk` fades out where the slime
   * stands and in `maxWalk` from the slot; `moveSpeed` 0 and reduced motion fade out and in at
   * the target. Arriving at a slot starts the sleep frames afresh; the end of a leave hands the
   * slime back to its status.
   */
  #stepDorm(
    dt: number,
    slime: Slime,
    ds: DormState,
    walker: Walker,
    region: Rect,
    moveSpeed: number,
    g: GatherParams,
  ): void {
    walker.dormActive = true;
    walker.gait = "gather";
    const kind = ds.phase === "gather" ? "gather" : "leave";
    if (walker.dormKind !== kind) {
      // A leave after a gather (or the reverse): the old trip is not this one's.
      walker.trip = null;
      walker.fade = null;
      walker.dormKind = kind;
    }
    const gathering = ds.phase === "gather";
    let target: Pt | null;
    if (gathering) target = g.dorm.pointOf(slime.id);
    else if (slime.anim === "call") target = null;
    else if (ds.to === undefined) target = null;
    else target = { x: region.x + ds.to.fx * region.w, y: region.y + ds.to.fy * region.h };
    const arrive = (at: Pt) => {
      walker.dormTarget = null;
      walker.dormKind = null;
      walker.x = at.x;
      walker.y = at.y;
      walker.trip = null;
      walker.fade = null;
      walker.dormActive = false;
      if (gathering) {
        ds.phase = "rest";
        slime.frameSince = g.now;
      } else {
        slime.dorm = undefined;
        walker.gait = gaitOf(slime.anim);
        walker.rest = restFor(walker.gait, walker.rnd);
      }
    };
    const fade = walker.fade;
    if (fade !== null) {
      fade.t += dt;
      if (fade.t < GATHER_FADE_S) return;
      if (fade.stage === "out") {
        walker.x = fade.to.x;
        walker.y = fade.to.y;
        fade.stage = "in";
        fade.t = 0;
        return;
      }
      walker.fade = null;
      if (fade.after === "arrive" && target !== null) arrive(target);
      return;
    }
    if (target === null) return;
    let trip = walker.trip;
    if (trip === null) {
      if (gathering && ds.delay > 0) {
        ds.delay -= dt;
        return;
      }
      const d = Math.hypot(target.x - walker.x, target.y - walker.y);
      if (d < MIN_TRIP_PX) {
        arrive(target);
        return;
      }
      if (moveSpeed <= 0 || g.reduced || (gathering && d > g.maxWalk && g.maxWalk <= 0)) {
        walker.fade = { stage: "out", t: 0, to: target, after: "arrive" };
        walker.dormTarget = target;
        return;
      }
      if (gathering && d > g.maxWalk) {
        const k = g.maxWalk / d;
        const to = {
          x: target.x - (target.x - walker.x) * k,
          y: target.y - (target.y - walker.y) * k,
        };
        walker.fade = { stage: "out", t: 0, to, after: "walk" };
        walker.dormTarget = target;
        return;
      }
      startTrip(walker, target, "wander");
      walker.dormTarget = target;
      trip = walker.trip;
      if (trip === null) {
        arrive(target);
        return;
      }
    }
    if (moveSpeed <= 0 || g.reduced) {
      walker.trip = null;
      return;
    }
    const len = Math.hypot(trip.to.x - trip.from.x, trip.to.y - trip.from.y);
    trip.u = Math.min(1, trip.u + (moveSpeed * g.factor * dt) / len);
    if (trip.u >= 1) arrive(trip.to);
    else this.#place(walker, trip);
  }
}
