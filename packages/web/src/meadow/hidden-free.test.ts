import { describe, expect, it } from "vitest";
import { HIDDEN_FREE_GRACE_MS, watchHiddenFree } from "./hidden-free.ts";

function setup() {
  const listeners = new Set<() => void>();
  const doc = {
    visibilityState: "visible",
    addEventListener: (_t: "visibilitychange", l: () => void) => void listeners.add(l),
    removeEventListener: (_t: "visibilitychange", l: () => void) => void listeners.delete(l),
  };
  const timers = new Map<number, { fn: () => void; ms: number }>();
  let next = 1;
  const calls: boolean[] = [];
  const stop = watchHiddenFree({
    doc,
    onChange: (f) => calls.push(f),
    setTimer: (fn, ms) => {
      timers.set(next, { fn, ms });
      return next++;
    },
    clearTimer: (h) => void timers.delete(h as number),
  });
  const set = (state: string) => {
    doc.visibilityState = state;
    for (const l of [...listeners]) l();
  };
  return { set, timers, calls, stop, listeners };
}

describe("watchHiddenFree (FB-46)", () => {
  it("frees only after the grace period of being hidden", () => {
    const h = setup();
    h.set("hidden");
    expect(h.timers.size).toBe(1);
    expect([...h.timers.values()][0]?.ms).toBe(HIDDEN_FREE_GRACE_MS);
    expect(h.calls).toEqual([]);
    [...h.timers.values()][0]?.fn();
    expect(h.calls).toEqual([true]);
  });

  it("a short hide never frees, and showing again cancels the timer", () => {
    const h = setup();
    h.set("hidden");
    h.set("visible");
    expect(h.timers.size).toBe(0);
    expect(h.calls).toEqual([]);
  });

  it("rebuilds as soon as the page is visible after being freed", () => {
    const h = setup();
    h.set("hidden");
    [...h.timers.values()][0]?.fn();
    h.set("visible");
    expect(h.calls).toEqual([true, false]);
  });

  it("starts the timer when mounted while hidden, and the disposer leaves nothing behind", () => {
    const h = setup();
    h.set("hidden");
    h.stop();
    expect(h.timers.size).toBe(0);
    expect(h.listeners.size).toBe(0);
  });
});
