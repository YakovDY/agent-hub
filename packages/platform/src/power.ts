import { type OsKind, osKind } from "./os.ts";

/** `monotonic`: wall advance beyond the monotonic clock (clock stops in sleep); `drift`: wall advance beyond the tick. */
export type WakeStrategy = "monotonic" | "drift";

export function wakeStrategyFor(kind: OsKind): WakeStrategy {
  return kind === "win32" ? "drift" : "monotonic";
}

export interface WakeSample {
  wall: number;
  mono: number;
}

/** Milliseconds the machine seems to have slept between two samples (may be <= 0). */
export function wakeJump(
  strategy: WakeStrategy,
  prev: WakeSample,
  now: WakeSample,
  tickMs: number,
): number {
  const wall = now.wall - prev.wall;
  if (strategy === "monotonic") return wall - (now.mono - prev.mono);
  return now.mono - prev.mono > 0 ? wall - tickMs : 0;
}

export interface WakeClock {
  wall(): number;
  mono(): number;
}

export interface WakeTimers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export interface WakeDetectorOptions {
  jumpMs: number;
  tickMs: number;
  onWake(jumpMs: number): void;
  onError?(error: unknown): void;
  clock?: WakeClock;
  timers?: WakeTimers;
  platform?: string;
  strategy?: WakeStrategy;
}

export interface PlatformWakeDetector {
  start(): void;
  stop(): void;
  tick(): boolean;
  injectJump(ms: number): void;
}

const systemClock: WakeClock = { wall: () => Date.now(), mono: () => performance.now() };
const systemTimers: WakeTimers = {
  set(fn, ms) {
    const handle = setTimeout(fn, ms);
    handle.unref();
    return handle;
  },
  clear(handle) {
    clearTimeout(handle as NodeJS.Timeout);
  },
};

export function createWakeDetector(options: WakeDetectorOptions): PlatformWakeDetector {
  const clock = options.clock ?? systemClock;
  const timers = options.timers ?? systemTimers;
  const strategy = options.strategy ?? wakeStrategyFor(osKind(options.platform));
  let timer: unknown = null;
  let stopped = true;
  let wallOffset = 0;
  let last: WakeSample = { wall: 0, mono: 0 };

  const sample = (): WakeSample => ({ wall: clock.wall() + wallOffset, mono: clock.mono() });

  const tick = (): boolean => {
    const now = sample();
    const jump = wakeJump(strategy, last, now, options.tickMs);
    last = now;
    if (!(jump > options.jumpMs)) return false;
    try {
      options.onWake(jump);
    } catch (error) {
      options.onError?.(error);
    }
    return true;
  };

  const schedule = (): void => {
    if (stopped) return;
    timer = timers.set(() => {
      timer = null;
      if (stopped) return;
      tick();
      schedule();
    }, options.tickMs);
  };

  return {
    start() {
      if (!stopped) return;
      stopped = false;
      last = sample();
      schedule();
    },
    stop() {
      stopped = true;
      if (timer !== null) timers.clear(timer);
      timer = null;
    },
    tick,
    injectJump(ms) {
      wallOffset += ms;
    },
  };
}
