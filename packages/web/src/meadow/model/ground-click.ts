import { CLICK_MS, CLICK_SLOP } from "./gesture.ts";
import type { Selection } from "./select.ts";

/**
 * Empty-ground click (FB-56, amends AD-90): a press on ground with no slime under it, released
 * within `CLICK_MS` and `CLICK_SLOP` px (the slime click rule), clears the selection when a session
 * or subagent is selected. A press on a slime (it lifts or clicks through the gesture) or on the
 * unseen-update dot never counts, and a drag or a long press is no click.
 */
export class GroundPress {
  #down: { x: number; y: number; t: number } | null = null;

  /** A press; only one on bare ground (no slime, not the dot) is tracked. */
  down(x: number, y: number, t: number, onSlime: boolean, onDot: boolean): void {
    this.#down = onSlime || onDot ? null : { x, y, t };
  }

  move(x: number, y: number): void {
    const d = this.#down;
    if (d !== null && Math.hypot(x - d.x, y - d.y) > CLICK_SLOP) this.#down = null;
  }

  cancel(): void {
    this.#down = null;
  }

  /** The release: true when the press was a ground click and something is selected. */
  up(x: number, y: number, t: number, selection: Selection): boolean {
    const d = this.#down;
    this.#down = null;
    if (d === null || selection === null) return false;
    return Math.hypot(x - d.x, y - d.y) <= CLICK_SLOP && t - d.t <= CLICK_MS;
  }
}
