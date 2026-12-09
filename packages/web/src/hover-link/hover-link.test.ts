import { describe, expect, it, vi } from "vitest";
import { DWELL_MS, needsScroll, shouldScroll } from "./scroll.ts";
import { createHoverLinkStore } from "./store.ts";

describe("hover link store", () => {
  it("sets, clears and notifies only on a change", () => {
    const store = createHoverLinkStore();
    const listener = vi.fn();
    const off = store.subscribe(listener);
    expect(store.get()).toBeNull();
    store.set("a");
    store.set("a");
    expect(store.get()).toBe("a");
    expect(listener).toHaveBeenCalledTimes(1);
    store.set(null);
    expect(store.get()).toBeNull();
    expect(listener).toHaveBeenCalledTimes(2);
    off();
    store.set("b");
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

describe("dwell and scroll decision", () => {
  const list = { top: 100, bottom: 500 };
  it("needs a scroll only when the row is not fully visible", () => {
    expect(needsScroll({ top: 120, bottom: 160 }, list)).toBe(false);
    expect(needsScroll({ top: 90, bottom: 130 }, list)).toBe(true);
    expect(needsScroll({ top: 480, bottom: 520 }, list)).toBe(true);
  });
  it("waits for the dwell and skips a lift", () => {
    const row = { top: 600, bottom: 640 };
    expect(shouldScroll({ dwellMs: DWELL_MS - 1, lifting: false, row, list })).toBe(false);
    expect(shouldScroll({ dwellMs: DWELL_MS, lifting: false, row, list })).toBe(true);
    expect(shouldScroll({ dwellMs: DWELL_MS, lifting: true, row, list })).toBe(false);
  });
});
