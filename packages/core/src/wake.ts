/**
 * Wake detection (AD-28). Every `tickMs` it compares how far the wall clock moved with how far
 * the monotonic clock moved; on macOS the monotonic clock pauses while the Mac sleeps, so a
 * wall advance more than `jumpMs` beyond the monotonic one means the Mac just woke. A wall
 * clock that moved backwards, or forwards by less, is not a wake.
 *
 * `injectJump(ms)` (the dev-only `POST /admin/v1/debug/clock-jump`) adds `ms` to a wall offset
 * only this detector reads, so the debug route drives the real detection path.
 */
import {
  createWakeDetector,
  type PlatformWakeDetector,
  type WakeStrategy,
} from "@agent-hub/platform/power";
import type { Clock, Timers } from "./domain/clock.ts";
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
  /** Defaults to the strategy for `process.platform` (win32: drift, else monotonic). */
  strategy?: WakeStrategy;
}

export class WakeDetector {
  private readonly inner: PlatformWakeDetector;

  constructor(options: WakeDetectorOptions) {
    this.inner = createWakeDetector({
      jumpMs: options.jumpMs,
      tickMs: options.tickMs,
      ...(options.clock ? { clock: options.clock } : {}),
      ...(options.timers ? { timers: options.timers } : {}),
      ...(options.strategy ? { strategy: options.strategy } : {}),
      onWake: (jump) => {
        options.log.info("wake_detected", { jumpMs: Math.round(jump) });
        options.onWake();
      },
      onError: (error) => {
        options.log.error("wake_handler_failed", {
          name: error instanceof Error ? error.name : "unknown",
        });
      },
    });
  }

  start(): void {
    this.inner.start();
  }

  stop(): void {
    this.inner.stop();
  }

  /** Makes the next tick see the wall clock `ms` further ahead (dev route). */
  injectJump(ms: number): void {
    this.inner.injectJump(ms);
  }

  /** One comparison; true when it detected a wake (and called `onWake`). */
  tick(): boolean {
    return this.inner.tick();
  }
}
