import { describe, expect, it, vi } from "vitest";
import { createResizeFreezeStore, KEY_BURST_MS } from "./store.ts";

function fake() {
  let now = 0;
  let next = 1;
  const timers = new Map<number, { at: number; cb: () => void }>();
  return {
    deps: {
      setTimeout: (cb: () => void, ms: number) => {
        const id = next++;
        timers.set(id, { at: now + ms, cb });
        return id;
      },
      clearTimeout: (h: unknown) => {
        timers.delete(h as number);
      },
    },
    advance(ms: number) {
      now += ms;
      for (const [id, t] of [...timers]) {
        if (t.at <= now) {
          timers.delete(id);
          t.cb();
        }
      }
    },
  };
}

describe("resize freeze store", () => {
  it("is set on drag start and cleared on drag end, notifying only on change", () => {
    const store = createResizeFreezeStore(fake().deps);
    const listener = vi.fn();
    const off = store.subscribe(listener);
    expect(store.get()).toBe(false);
    store.begin();
    store.begin();
    expect(store.get()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    store.end();
    expect(store.get()).toBe(false);
    expect(listener).toHaveBeenCalledTimes(2);
    off();
    store.begin();
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("treats keyboard steps as a burst that clears after the last one", () => {
    const clock = fake();
    const store = createResizeFreezeStore(clock.deps);
    const listener = vi.fn();
    store.subscribe(listener);
    store.pulse();
    clock.advance(KEY_BURST_MS - 10);
    store.pulse();
    clock.advance(KEY_BURST_MS - 10);
    expect(store.get()).toBe(true);
    clock.advance(10);
    expect(store.get()).toBe(false);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("stays set while a drag is on even after a burst ends", () => {
    const clock = fake();
    const store = createResizeFreezeStore(clock.deps);
    store.begin();
    store.pulse();
    clock.advance(KEY_BURST_MS);
    expect(store.get()).toBe(true);
    store.end();
    expect(store.get()).toBe(false);
  });
});
