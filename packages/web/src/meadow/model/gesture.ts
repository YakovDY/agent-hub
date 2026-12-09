/** A click is a press shorter than this (ms) that moved at most `CLICK_SLOP` px. */
export const CLICK_MS = 250;
export const CLICK_SLOP = 4;

export type GestureEvent = { kind: "click"; x: number; y: number } | null;

/**
 * Pointer gesture state machine (AD-91). Story 2 has only the click branch: down, then up within
 * 250 ms and 4 px gives one click at the press point; a longer press, a larger move or a cancel
 * gives nothing. Story 3 adds lift, shake and slam to the same machine.
 */
export class Gesture {
  #down: { x: number; y: number; t: number } | null = null;
  #moved = false;

  down(x: number, y: number, t: number): void {
    this.#down = { x, y, t };
    this.#moved = false;
  }

  move(x: number, y: number): void {
    const d = this.#down;
    if (d !== null && Math.hypot(x - d.x, y - d.y) > CLICK_SLOP) this.#moved = true;
  }

  up(x: number, y: number, t: number): GestureEvent {
    const d = this.#down;
    this.#down = null;
    if (d === null) return null;
    if (this.#moved || Math.hypot(x - d.x, y - d.y) > CLICK_SLOP || t - d.t > CLICK_MS) return null;
    return { kind: "click", x: d.x, y: d.y };
  }

  cancel(): void {
    this.#down = null;
  }
}
