import { describe, expect, it } from "vitest";
import { createWakeDetector, type WakeTimers, wakeStrategyFor } from "./power.ts";

function rig(platform: string) {
  const state = { wall: 1_000_000, mono: 5000 };
  const woke: number[] = [];
  const timers: WakeTimers = { set: () => 1, clear: () => {} };
  const detector = createWakeDetector({
    jumpMs: 30_000,
    tickMs: 1000,
    platform,
    clock: { wall: () => state.wall, mono: () => state.mono },
    timers,
    onWake: (ms) => woke.push(ms),
  });
  detector.start();
  return { state, woke, detector };
}

describe("wake strategies", () => {
  it("picks drift only on win32", () => {
    expect(wakeStrategyFor("win32")).toBe("drift");
    expect(wakeStrategyFor("darwin")).toBe("monotonic");
    expect(wakeStrategyFor("linux")).toBe("monotonic");
  });
  it("monotonic: wall 40 s ahead of mono is one wake", () => {
    for (const platform of ["darwin", "linux"]) {
      const { state, woke, detector } = rig(platform);
      state.wall += 1000 + 40_000;
      state.mono += 1000;
      expect(detector.tick()).toBe(true);
      expect(woke).toEqual([40_000]);
    }
  });
  it("drift: wall 40 s beyond the tick with mono advanced is one wake", () => {
    const { state, woke, detector } = rig("win32");
    state.wall += 1000 + 40_000;
    state.mono += 1000 + 40_000;
    expect(detector.tick()).toBe(true);
    expect(woke).toEqual([40_000]);
  });
  it("does not fire when in step or wall moves backwards", () => {
    for (const platform of ["darwin", "linux", "win32"]) {
      const { state, detector } = rig(platform);
      state.wall += 1000;
      state.mono += 1000;
      expect(detector.tick()).toBe(false);
      state.wall -= 60_000;
      state.mono += 1000;
      expect(detector.tick()).toBe(false);
    }
  });
  it("injectJump drives the same path and handler errors reach onError", () => {
    const errors: unknown[] = [];
    const state = { wall: 0, mono: 0 };
    const d = createWakeDetector({
      jumpMs: 30_000,
      tickMs: 1000,
      platform: "darwin",
      clock: { wall: () => state.wall, mono: () => state.mono },
      timers: { set: () => 1, clear: () => {} },
      onWake: () => {
        throw new Error("x");
      },
      onError: (e) => errors.push(e),
    });
    d.start();
    d.injectJump(60_000);
    expect(d.tick()).toBe(true);
    expect(errors).toHaveLength(1);
    expect(d.tick()).toBe(false);
  });
});
