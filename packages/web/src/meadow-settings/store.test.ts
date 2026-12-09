import { describe, expect, it } from "vitest";
import type { DeviceKv } from "../auth/device-store.ts";
import { DEFAULT_SETTINGS } from "./schema.ts";
import { createPersistentSettingsStore, SETTINGS_KEY } from "./store.ts";

function fakeKv(initial?: unknown, opts: { failGet?: boolean; failPut?: boolean } = {}) {
  const writes: unknown[] = [];
  const kv: DeviceKv = {
    get: async (key) => {
      expect(key).toBe(SETTINGS_KEY);
      if (opts.failGet) throw new Error("read failed");
      return initial;
    },
    put: async (key, value) => {
      expect(key).toBe(SETTINGS_KEY);
      if (opts.failPut) throw new Error("write failed");
      writes.push(value);
    },
  };
  return { kv, writes };
}

function fakeScheduler() {
  const pending: Array<{ fn: () => void; ms: number; live: boolean }> = [];
  return {
    schedule(fn: () => void, ms: number) {
      const entry = { fn, ms, live: true };
      pending.push(entry);
      return () => {
        entry.live = false;
      };
    },
    fire() {
      for (const entry of pending.splice(0)) if (entry.live) entry.fn();
    },
    live: () => pending.filter((e) => e.live).length,
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("persistent meadow settings store (AD-94)", () => {
  it("loads a valid record", async () => {
    const { kv } = fakeKv({ ...DEFAULT_SETTINGS, moveSpeed: 25 });
    const store = createPersistentSettingsStore({ kv });
    await store.load();
    expect(store.get().moveSpeed).toBe(25);
  });

  it("loads a partial record with clamping and drops unknown keys", async () => {
    const { kv } = fakeKv({ moveSpeed: 25, slimeScale: 9, foo: 1, holdMs: "x" });
    const store = createPersistentSettingsStore({ kv });
    await store.load();
    expect(store.get()).toEqual({ ...DEFAULT_SETTINGS, moveSpeed: 25, slimeScale: 6 });
  });

  it("falls back to the defaults for garbage and for a throwing store, and never throws", async () => {
    for (const initial of ["junk", 7, [], null, undefined]) {
      const store = createPersistentSettingsStore({ kv: fakeKv(initial).kv });
      await expect(store.load()).resolves.toBeUndefined();
      expect(store.get()).toEqual(DEFAULT_SETTINGS);
    }
    const broken = createPersistentSettingsStore({ kv: fakeKv(undefined, { failGet: true }).kv });
    await expect(broken.load()).resolves.toBeUndefined();
    expect(broken.get()).toEqual(DEFAULT_SETTINGS);
  });

  it("reads once, and a change made before the read finished wins", async () => {
    let reads = 0;
    const kv: DeviceKv = {
      get: async () => {
        reads++;
        return { moveSpeed: 40 };
      },
      put: async () => {},
    };
    const store = createPersistentSettingsStore({ kv, schedule: fakeScheduler().schedule });
    const first = store.load();
    store.set({ moveSpeed: 5 });
    await first;
    await store.load();
    expect(reads).toBe(1);
    expect(store.get().moveSpeed).toBe(5);
  });

  it("writes nothing until a change, then once for three changes within the quiet time", async () => {
    const { kv, writes } = fakeKv();
    const timer = fakeScheduler();
    const store = createPersistentSettingsStore({ kv, schedule: timer.schedule });
    await store.load();
    expect(timer.live()).toBe(0);
    store.set({ moveSpeed: 1 });
    store.set({ moveSpeed: 15 });
    store.set({ moveSpeed: 150 });
    expect(timer.live()).toBe(1);
    expect(store.get().moveSpeed).toBe(60);
    timer.fire();
    await flush();
    expect(writes).toEqual([{ ...DEFAULT_SETTINGS, moveSpeed: 60 }]);
  });

  it("uses a 300 ms quiet time by default", () => {
    const delays: number[] = [];
    const store = createPersistentSettingsStore({
      kv: fakeKv().kv,
      schedule: (_fn, ms) => {
        delays.push(ms);
        return () => {};
      },
    });
    store.set({ moveSpeed: 2 });
    expect(delays).toEqual([300]);
  });

  it("keeps the value and flags the error when the write fails, and clears it on a later success", async () => {
    const timer = fakeScheduler();
    let fail = true;
    const kv: DeviceKv = {
      get: async () => undefined,
      put: async () => {
        if (fail) throw new Error("full");
      },
    };
    const store = createPersistentSettingsStore({ kv, schedule: timer.schedule });
    let calls = 0;
    store.subscribe(() => calls++);
    store.set({ translucency: 33 });
    timer.fire();
    await flush();
    expect(store.saveError()).toBe(true);
    expect(store.get().translucency).toBe(33);
    expect(calls).toBeGreaterThanOrEqual(2);
    fail = false;
    store.set({ translucency: 34 });
    timer.fire();
    await flush();
    expect(store.saveError()).toBe(false);
  });

  it("puts every key back to its default and saves", async () => {
    const { kv, writes } = fakeKv();
    const timer = fakeScheduler();
    const store = createPersistentSettingsStore({ kv, schedule: timer.schedule });
    store.set({ moveSpeed: 25, translucency: 40 });
    store.reset();
    expect(store.get()).toEqual(DEFAULT_SETTINGS);
    timer.fire();
    await flush();
    expect(writes).toEqual([DEFAULT_SETTINGS]);
  });
});
