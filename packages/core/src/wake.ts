/**
 * Wake detection (AD-28). Every `tickMs` it compares how far the wall clock moved with how far
 * the monotonic clock moved; on macOS the monotonic clock pauses while the Mac sleeps, so a
 * wall advance more than `jumpMs` beyond the monotonic one means the Mac just woke. A wall
 * clock that moved backwards, or forwards by less, is not a wake.
 *
 * `injectJump(ms)` (the dev-only `POST /admin/v1/debug/clock-jump`) adds `ms` to a wall offset
 * only this detector reads, so the debug route drives the real detection path.
 */
import { type Clock, systemClock, systemTimers, type Timers } from "./domain/signals.ts";
import type { Logger } from "./log.ts";

export interface WakeDetectorOptions {
  /** `wakeJumpMs` (30 000). */
  jumpMs: number;
  /** `wakeTickMs` (1000). */
  tickMs: number;
  onWake: () => void;
  log: Logger;
  clock?: Clock;
  timers?: Timers;
}

export class WakeDetector {
  private readonly options: WakeDetectorOptions;
  private readonly clock: Clock;
  private readonly timers: Timers;
  private timer: unknown = null;
  private stopped = true;
  /** Added to the wall clock by `injectJump` (detector only). */
  private wallOffset = 0;
  private lastWall = 0;
  private lastMono = 0;

  constructor(options: WakeDetectorOptions) {
    this.options = options;
    this.clock = options.clock ?? systemClock;
    this.timers = options.timers ?? systemTimers;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.lastWall = this.wall();
    this.lastMono = this.clock.mono();
    this.schedule();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
  }

  /** Makes the next tick see the wall clock `ms` further ahead (dev route). */
  injectJump(ms: number): void {
    this.wallOffset += ms;
  }

  /** One comparison; true when it detected a wake (and called `onWake`). */
  tick(): boolean {
    const wall = this.wall();
    const mono = this.clock.mono();
    const jump = wall - this.lastWall - (mono - this.lastMono);
    this.lastWall = wall;
    this.lastMono = mono;
    if (!(jump > this.options.jumpMs)) return false;
    this.options.log.info("wake_detected", { jumpMs: Math.round(jump) });
    try {
      this.options.onWake();
    } catch (error) {
      this.options.log.error("wake_handler_failed", {
        name: error instanceof Error ? error.name : "unknown",
      });
    }
    return true;
  }

  private wall(): number {
    return this.clock.wall() + this.wallOffset;
  }

  private schedule(): void {
    if (this.stopped) return;
    this.timer = this.timers.set(() => {
      this.timer = null;
      if (this.stopped) return;
      this.tick();
      this.schedule();
    }, this.options.tickMs);
  }
}
