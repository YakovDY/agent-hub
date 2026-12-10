import { fnv1a, mulberry32 } from "./prng.ts";

/** A click is a press shorter than this (ms) that moved at most `CLICK_SLOP` px (CSS px). */
export const CLICK_MS = 250;
export const CLICK_SLOP = 4;
/** A press held this long (ms) lifts the slime even without moving. */
export const HOLD_MS = 250;
/**
 * The hand's thresholds are in CSS px, not art px, so a gesture feels the same at every auto
 * scale (AD-91 amended; they equal the arch's 6 art px and 300 art px/s at the default scale 3).
 * A shake is side to side (user, 2026-12-09): only horizontal (x) reversals count. A reversal counts
 * after `SHAKE_TRAVEL` of travel the other way; `SHAKE_REVERSALS` of them inside `SHAKE_WINDOW_MS`
 * is a shake, which shows until `SHAKE_HOLD_MS` after the last reversal.
 */
export const SHAKE_TRAVEL = 18;
export const SHAKE_REVERSALS = 4;
export const SHAKE_WINDOW_MS = 800;
export const SHAKE_HOLD_MS = 300;
/**
 * How long a slime stays dizzy once its shake is over (FB-37), ms: a random 2 to 5 s, seeded by the
 * slime and its gesture count so a replay (and a test) draws the same time. The timer starts
 * `SHAKE_WINDOW_MS` after the last reversal and a new shake restarts it; the dizziness runs from
 * the first shake (in the air or on the ground) until it ends. Presentation only.
 */
export const DIZZY_MIN_MS = 2000;
export const DIZZY_MAX_MS = 5000;
export function dizzyMs(id: string, gesture: number): number {
  const rnd = mulberry32(fnv1a(`${id}:dizzy:${gesture}`));
  return DIZZY_MIN_MS + rnd() * (DIZZY_MAX_MS - DIZZY_MIN_MS);
}

/** Pointer movement against the run that confirms a turn (CSS px). */
const TURN_SLOP = 2;
/** A release moving down at least this fast (CSS px/s, over the last `SLAM_WINDOW_MS`) is a slam. */
export const SLAM_SPEED = 900;
export const SLAM_WINDOW_MS = 80;

export type GestureEvent =
  | { kind: "click"; x: number; y: number }
  /** The slime is picked up; `x`, `y` is the press point, `px`, `py` the pointer now. */
  | { kind: "lift"; x: number; y: number; px: number; py: number }
  /**
   * The pointer was let go while lifted; `nudge` when it was shaken or slammed; `shakeAt` is the
   * time of the last shake reversal when the gesture was shaken (FB-37 dizzy timer), else null.
   */
  | { kind: "release"; slam: boolean; nudge: boolean; shakeAt: number | null }
  /** Cancel, Esc or blur while lifted: put down gently, no nudge. */
  | { kind: "cancel" };

/** Direction reversals of the x axis: counts a turn after at least `SHAKE_TRAVEL` of travel. */
class Axis {
  #dir = 0;
  #from = 0;
  #ext = 0;

  start(v: number): void {
    this.#dir = 0;
    this.#from = v;
    this.#ext = v;
  }

  /** Feeds a sample; true when it completes a reversal. */
  feed(v: number): boolean {
    if (this.#dir === 0) {
      if (v === this.#ext) return false;
      this.#dir = v > this.#ext ? 1 : -1;
      this.#ext = v;
      return false;
    }
    if ((v - this.#ext) * this.#dir > 0) {
      this.#ext = v;
      return false;
    }
    if ((this.#ext - v) * this.#dir < TURN_SLOP) return false;
    const counted = Math.abs(this.#ext - this.#from) >= SHAKE_TRAVEL;
    this.#from = this.#ext;
    this.#ext = v;
    this.#dir = -this.#dir;
    return counted;
  }
}

/**
 * Pointer gesture state machine (AD-91): a press on a slime that is released within 250 ms and
 * 4 px is a click; held 250 ms, or moved past 4 px, it lifts the slime. A lifted slime can be
 * shaken (fast side-to-side reversals) and released: a fast downward throw is a slam, any other release a
 * gentle landing. A shake and a slam are nudges, at most one per gesture. Inputs are CSS px with
 * timestamps in ms; there are no timers, so a test drives it with recorded traces.
 */
export class Gesture {
  #state: "idle" | "pressed" | "lifted" = "idle";
  #down: { x: number; y: number; t: number } | null = null;
  #last = { x: 0, y: 0 };
  #samples: Array<{ y: number; t: number }> = [];
  readonly #axis = new Axis();
  #reversals: number[] = [];
  #shaken = false;
  #shakeUntil = Number.NEGATIVE_INFINITY;
  #lastShake: number | null = null;

  get lifted(): boolean {
    return this.#state === "lifted";
  }

  get pressed(): boolean {
    return this.#state === "pressed";
  }

  /** Whether the lifted slime has been shaken in this gesture. */
  get shaken(): boolean {
    return this.#shaken;
  }

  /**
   * The time of the last direction reversal of a shake in this gesture, null before the first
   * shake. The shake is over `SHAKE_WINDOW_MS` after it (FB-37: the dizzy timer starts then).
   */
  get lastShakeAt(): number | null {
    return this.#state === "lifted" ? this.#lastShake : null;
  }

  /** True while a shake shows: from the fourth reversal to 300 ms after the last one. */
  shaking(t: number): boolean {
    return this.#state === "lifted" && t < this.#shakeUntil;
  }

  /** A press; only a press on a slime starts anything (empty ground lifts nothing). */
  down(x: number, y: number, t: number, onSlime = true): void {
    this.#reset();
    if (!onSlime) return;
    this.#state = "pressed";
    this.#down = { x, y, t };
    this.#last = { x, y };
  }

  move(x: number, y: number, t: number): GestureEvent[] {
    this.#last = { x, y };
    const d = this.#down;
    if (this.#state === "pressed" && d !== null) {
      if (Math.hypot(x - d.x, y - d.y) > CLICK_SLOP) return [this.#lift(x, y, t)];
      return [];
    }
    if (this.#state === "lifted") this.#sample(x, y, t);
    return [];
  }

  /** Time passes: a press held `HOLD_MS` lifts the slime. */
  tick(t: number): GestureEvent[] {
    const d = this.#down;
    if (this.#state === "pressed" && d !== null && t - d.t >= HOLD_MS) {
      return [this.#lift(this.#last.x, this.#last.y, t)];
    }
    return [];
  }

  up(x: number, y: number, t: number): GestureEvent[] {
    const d = this.#down;
    if (this.#state === "idle" || d === null) return [];
    const events: GestureEvent[] = [];
    if (this.#state === "pressed") {
      if (Math.hypot(x - d.x, y - d.y) > CLICK_SLOP || t - d.t > CLICK_MS) {
        // Held (or dragged) before the release: it was lifted, and now it is put down.
        events.push(this.#lift(x, y, t));
      } else {
        this.#reset();
        return [{ kind: "click", x: d.x, y: d.y }];
      }
    }
    this.#sample(x, y, t);
    const slam = this.#slamSpeed(t) >= SLAM_SPEED;
    const nudge = this.#shaken || slam;
    const shakeAt = this.#shaken ? this.#lastShake : null;
    this.#reset();
    events.push({ kind: "release", slam, nudge, shakeAt });
    return events;
  }

  /** `pointercancel`, Esc or blur: a lifted slime is put down gently with no nudge. */
  cancel(): GestureEvent[] {
    const was = this.#state === "lifted";
    this.#reset();
    return was ? [{ kind: "cancel" }] : [];
  }

  #lift(x: number, y: number, t: number): GestureEvent {
    const d = this.#down as { x: number; y: number; t: number };
    this.#state = "lifted";
    this.#samples = [];
    this.#reversals = [];
    this.#shaken = false;
    this.#shakeUntil = Number.NEGATIVE_INFINITY;
    this.#lastShake = null;
    this.#axis.start(x);
    this.#sample(x, y, t);
    return { kind: "lift", x: d.x, y: d.y, px: x, py: y };
  }

  #sample(x: number, y: number, t: number): void {
    this.#samples.push({ y, t });
    while (
      this.#samples.length > 2 &&
      (this.#samples[1] as { t: number }).t <= t - SLAM_WINDOW_MS
    ) {
      this.#samples.shift();
    }
    if (!this.#axis.feed(x)) return;
    this.#reversals.push(t);
    this.#reversals = this.#reversals.filter((r) => t - r <= SHAKE_WINDOW_MS);
    if (this.#reversals.length >= SHAKE_REVERSALS) {
      this.#shaken = true;
      this.#shakeUntil = t + SHAKE_HOLD_MS;
      this.#lastShake = t;
    }
  }

  /** Downward speed over the last `SLAM_WINDOW_MS`, CSS px/s (0 when upward or too few samples). */
  #slamSpeed(t: number): number {
    const last = this.#samples[this.#samples.length - 1];
    if (last === undefined) return 0;
    let first = last;
    for (const s of this.#samples) {
      if (s.t >= t - SLAM_WINDOW_MS) {
        first = s;
        break;
      }
    }
    const dt = last.t - first.t;
    return dt > 0 ? ((last.y - first.y) / dt) * 1000 : 0;
  }

  #reset(): void {
    this.#state = "idle";
    this.#down = null;
    this.#samples = [];
    this.#reversals = [];
    this.#shaken = false;
    this.#shakeUntil = Number.NEGATIVE_INFINITY;
    this.#lastShake = null;
  }
}
