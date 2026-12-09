/** Share of the remaining distance the carried slime covers per 1/60 s step (never a jump). */
export const CARRY_EASE = 1 / 3;
/** Fall acceleration of a gently released slime, art px/s². */
export const FALL_G = 600;

export interface Pt {
  x: number;
  y: number;
}

/** Keeps a ground point inside the project's region (main) or the parent's radius (subagent). */
export type Clamp = (p: Pt) => Pt;

/**
 * The carry of one lifted slime (AD-91), in art px. The pointer moves the slime's foot through a
 * smoothing step, from where the slime stood: the grab offset is kept, so it never snaps to the
 * cursor and the first frame shows height 0. The shadow (the ground point) follows FB-14's rule
 * with `liftHeight`: its x is the slime's x; its y stands still until the foot is lifted more than
 * `liftHeight` above it, then rises with the foot, and comes down again when the foot goes below
 * it. The ground point is clamped (a leash): the slime hangs above the clamped ground, never
 * beyond, so a drop never jumps. After a release `fall` lowers the height to 0.
 */
export class Carry {
  #foot: Pt = { x: 0, y: 0 };
  #grab: Pt = { x: 0, y: 0 };
  #target: Pt = { x: 0, y: 0 };
  #ground: Pt = { x: 0, y: 0 };
  #height = 0;
  #fallTime = 0;
  #fallFrom = 0;

  /** The slime stood at `ground` when the pointer (art px) took it. */
  start(ground: Pt, pointer: Pt): void {
    this.#foot = { ...ground };
    this.#ground = { ...ground };
    this.#grab = { x: pointer.x - ground.x, y: pointer.y - ground.y };
    this.#target = { ...ground };
    this.#height = 0;
  }

  move(pointer: Pt): void {
    this.#target = { x: pointer.x - this.#grab.x, y: pointer.y - this.#grab.y };
  }

  /** The shadow point: where the slime lands if it is let go now. */
  get ground(): Pt {
    return this.#ground;
  }

  /** The foot's height above the shadow, art px. */
  get height(): number {
    return this.#height;
  }

  /** One model step of `dt` seconds. */
  step(dt: number, liftHeight: number, clamp: Clamp): void {
    const k = 1 - (1 - CARRY_EASE) ** (dt * 60);
    const foot = this.#foot;
    foot.x += (this.#target.x - foot.x) * k;
    foot.y += (this.#target.y - foot.y) * k;
    let g = this.#ground.y;
    if (foot.y < g - liftHeight) g = foot.y + liftHeight;
    if (foot.y > g) g = foot.y;
    const c = clamp({ x: foot.x, y: g });
    foot.x = c.x;
    this.#ground = { x: c.x, y: c.y };
    foot.y = Math.min(Math.max(foot.y, c.y - liftHeight), c.y);
    this.#height = c.y - foot.y;
  }

  /** Lets go: the next `fall` calls lower the height from where it is. */
  release(): void {
    this.#fallTime = 0;
    this.#fallFrom = this.#height;
  }

  /** One fall step of `dt` seconds; true once the slime stands on the ground. */
  fall(dt: number): boolean {
    this.#fallTime += dt;
    this.#height = Math.max(0, this.#fallFrom - 0.5 * FALL_G * this.#fallTime ** 2);
    return this.#height === 0;
  }
}
