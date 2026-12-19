/** Time seams shared by every domain: stamps, the clock and timers (injected in tests). */
/** `wall` = `Date.now()` (display, storage); `mono` = `performance.now()` (all ordering). */
export interface Stamp {
  wall: number;
  mono: number;
}

export interface Clock {
  wall(): number;
  mono(): number;
}

export const systemClock: Clock = {
  wall: () => Date.now(),
  mono: () => performance.now(),
};

export function stampOf(clock: Clock): Stamp {
  return { wall: clock.wall(), mono: clock.mono() };
}

/** Timer seam so schedulers run on an injected clock in tests. */
export interface Timers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export const systemTimers: Timers = {
  set(fn, ms) {
    const handle = setTimeout(fn, ms);
    handle.unref();
    return handle;
  },
  clear(handle) {
    clearTimeout(handle as NodeJS.Timeout);
  },
};
