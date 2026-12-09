import { SUB_VARIANTS } from "../art/variants.ts";
import { playMs } from "./anim.ts";
import type { Layout } from "./layout.ts";
import { fnv1a, mulberry32 } from "./prng.ts";
import type { Slime } from "./scene.ts";
import { slimeId } from "./select.ts";

export const ORBIT_REST_MIN_S = 0.5;
export const ORBIT_REST_MAX_S = 2;
/** The `sub-in` end point of variant 1, in cell px to the right of the parent (frame 0 stands at the parent). */
export const SUB_IN_OFFSET = 14;

/**
 * Where a subagent's `sub-in` variant ends, cell px to the right of the parent: the shift of the
 * variant's own anchor (variant 1 -14, variant 2 -15), so frame 0 of the art stands at the parent.
 */
export const subInOffset = (variant: number): number =>
  -((SUB_VARIANTS["sub-in"][variant] ?? SUB_VARIANTS["sub-in"][0])?.anchor.dx ?? -SUB_IN_OFFSET);

interface Orbiter {
  x: number;
  y: number;
  target: { x: number; y: number } | null;
  rest: number;
  rnd: () => number;
  /** `sub-done` variant 1: the walk into the parent, from where it started, seconds elapsed. */
  home: { x: number; y: number; t: number } | null;
}

export interface OrbitParams {
  /** Parent ground points by main slime id. */
  parent: (id: string) => { readonly x: number; readonly y: number } | undefined;
  layout: Layout;
  /** Art px/s of a main slime; a subagent walks `moveSpeed × speedFactor`. */
  moveSpeed: number;
  speedFactor: number;
  /** Largest distance from the parent, art px. */
  radius: number;
  /** Draw size of a subagent relative to the field scale (the `sub-in` offset scales with it). */
  size: number;
  /** The animation speed factor (the `sub-done` walk into the parent lasts as long as its play). */
  animSpeed?: number;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);

/**
 * Orbit of subagent slimes around their parent (AD-89): attached at `parent + (14, 0)` while
 * `sub-in` plays, then rest 0.5-2 s and walk at `moveSpeed × subagentSpeedFactor` toward a seeded
 * point in the disc of `subagentRadius` around the parent's current position, walking only while
 * `sub-work`. After every step the position is clamped to the radius and into the field, so a
 * parent that walks off pulls its subagents along. Seeded by `fnv1a(sessionId:agentId)`.
 */
export class Orbit {
  readonly #orbiters = new Map<string, Orbiter>();
  #scale: number | null = null;

  position(id: string): { readonly x: number; readonly y: number } | undefined {
    return this.#orbiters.get(id);
  }

  #held: ReadonlySet<string> = new Set();

  /** Replaces the set of held slime ids; a held subagent stands where it is (story 3). */
  hold(ids: ReadonlySet<string>): void {
    this.#held = ids;
  }

  /** Puts a subagent at a ground point (a dropped subagent stays there, within its radius). */
  place(id: string, x: number, y: number): void {
    const o = this.#orbiters.get(id);
    if (o === undefined) return;
    o.x = x;
    o.y = y;
    o.target = null;
  }

  /** Adds orbiters for new subagent slimes at their parent and drops the rest; every relayout. */
  sync(subs: Iterable<Slime>, p: OrbitParams): void {
    if (this.#scale !== null && this.#scale !== p.layout.scale) {
      // Screen = art px x scale: rescale with the walkers so nothing jumps.
      const k = this.#scale / p.layout.scale;
      for (const o of this.#orbiters.values()) {
        o.x *= k;
        o.y *= k;
        if (o.target !== null) o.target = { x: o.target.x * k, y: o.target.y * k };
      }
    }
    this.#scale = p.layout.scale;
    const keep = new Set<string>();
    for (const slime of subs) {
      keep.add(slime.id);
      if (this.#orbiters.has(slime.id)) continue;
      const parent = p.parent(slimeId(slime.sessionId));
      if (parent === undefined) continue;
      const rnd = mulberry32(fnv1a(`${slime.sessionId}:${slime.agentId}`));
      this.#orbiters.set(slime.id, {
        x: parent.x + subInOffset(slime.variant) * p.size,
        y: parent.y,
        target: null,
        rest: ORBIT_REST_MIN_S + rnd() * (ORBIT_REST_MAX_S - ORBIT_REST_MIN_S),
        rnd,
        home: null,
      });
    }
    for (const id of [...this.#orbiters.keys()]) if (!keep.has(id)) this.#orbiters.delete(id);
  }

  /** One fixed model step of `dt` seconds. */
  step(dt: number, subs: Iterable<Slime>, p: OrbitParams): void {
    for (const slime of subs) {
      const o = this.#orbiters.get(slime.id);
      const parent = p.parent(slimeId(slime.sessionId));
      if (o === undefined || parent === undefined) continue;
      if (this.#held.has(slime.id)) {
        // Held by a hand or a bubble: it stands, but a parent that walks off still pulls it along.
        o.target = null;
        this.#clamp(o, parent, p);
        continue;
      }
      if (slime.anim === "sub-in") {
        // Attached: it comes out of the parent and goes where the parent goes.
        o.x = parent.x + subInOffset(slime.variant) * p.size;
        o.y = parent.y;
        o.target = null;
        continue;
      }
      if (slime.leaving && slime.anim === "sub-done" && slime.variant === 0) {
        // "Повертається в батька": the art stays in place and shrinks; the slime walks into the
        // parent's centre during the play, then leaves.
        o.target = null;
        o.home ??= { x: o.x, y: o.y, t: 0 };
        o.home.t += dt;
        const u = Math.min(1, (o.home.t * 1000) / playMs("sub-done", p.animSpeed ?? 1, true, 0));
        o.x = o.home.x + (parent.x - o.home.x) * u;
        o.y = o.home.y + (parent.y - o.home.y) * u;
        this.#clamp(o, parent, p);
        continue;
      }
      o.home = null;
      if (slime.anim === "sub-work" && p.moveSpeed > 0) this.#wander(o, dt, parent, p);
      else o.target = null;
      this.#clamp(o, parent, p);
    }
  }

  #wander(o: Orbiter, dt: number, parent: { x: number; y: number }, p: OrbitParams): void {
    if (o.target === null) {
      o.rest -= dt;
      if (o.rest > 0) return;
      const a = o.rnd() * Math.PI * 2;
      const r = Math.sqrt(o.rnd()) * p.radius;
      o.target = { x: parent.x + Math.cos(a) * r, y: parent.y + Math.sin(a) * r };
    }
    const dx = o.target.x - o.x;
    const dy = o.target.y - o.y;
    const d = Math.hypot(dx, dy);
    const stride = p.moveSpeed * p.speedFactor * dt;
    if (d <= stride) {
      o.x = o.target.x;
      o.y = o.target.y;
      o.target = null;
      o.rest = ORBIT_REST_MIN_S + o.rnd() * (ORBIT_REST_MAX_S - ORBIT_REST_MIN_S);
    } else {
      o.x += (dx / d) * stride;
      o.y += (dy / d) * stride;
    }
  }

  /** Keeps the subagent within `radius` of its parent, then inside the field. */
  #clamp(o: Orbiter, parent: { x: number; y: number }, p: OrbitParams): void {
    const dx = o.x - parent.x;
    const dy = o.y - parent.y;
    const d = Math.hypot(dx, dy);
    if (d > p.radius) {
      o.x = parent.x + (dx / d) * p.radius;
      o.y = parent.y + (dy / d) * p.radius;
    }
    o.x = clamp(o.x, 0, p.layout.width);
    o.y = clamp(o.y, 0, p.layout.height);
  }
}
