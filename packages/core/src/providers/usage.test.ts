/** FB-49 P8: the generic usage scheduler (fake timers, injected provider ops). */
import type { UsageSnapshot } from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UsageService } from "./usage.ts";

function snapshot(fetchedAt: string, pct = 50): UsageSnapshot {
  return {
    indicator: { valuePct: pct, label: `${pct}%`, tone: "ok" },
    panel: { title: "t", sections: [] },
    fetchedAt,
    refreshable: true,
  };
}

describe("UsageService", () => {
  const warns: Array<Record<string, unknown>> = [];
  let calls: string[];
  let cache: Map<string, UsageSnapshot | null>;
  let providers: Array<{ id: string; usage: boolean; on: boolean }>;
  let answer: () => Promise<UsageSnapshot | null>;
  const log = {
    debug() {},
    info() {},
    warn: (_event: string, fields?: Record<string, unknown>) => warns.push(fields ?? {}),
    error() {},
  };

  function make(): UsageService {
    return new UsageService({
      providers: () => providers,
      cached: (id) => cache.get(id) ?? null,
      call: (id) => {
        calls.push(id);
        return answer();
      },
      adopt: (id, usage) => cache.set(id, usage),
      log: log as never,
      now: Date.now,
    });
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-17T10:00:00.000Z"));
    warns.length = 0;
    calls = [];
    cache = new Map();
    providers = [
      { id: "a", usage: true, on: true },
      { id: "b", usage: false, on: true },
    ];
    answer = async () => snapshot(new Date().toISOString());
  });
  afterEach(() => vi.useRealTimers());

  it("refreshes a stale provider when the first socket connects, then every 5 minutes", async () => {
    const service = make();
    service.clients(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toEqual(["a"]);
    service.clients(2);
    expect(calls).toEqual(["a"]);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(calls).toEqual(["a", "a"]);
    service.clients(0);
    await vi.advanceTimersByTimeAsync(900_000);
    expect(calls).toEqual(["a", "a"]);
    service.stop();
  });

  it("keeps a fresh snapshot on the first socket", async () => {
    cache.set("a", snapshot(new Date(Date.now() - 60_000).toISOString()));
    const service = make();
    service.clients(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toEqual([]);
    service.stop();
  });

  it("throttles to one op per 30 s and shares an in-flight op", async () => {
    let release: (value: UsageSnapshot) => void = () => {};
    answer = () => new Promise((resolve) => (release = resolve));
    const service = make();
    const one = service.refresh("a");
    const two = service.refresh("a");
    expect(calls).toEqual(["a"]);
    release(snapshot(new Date().toISOString(), 40));
    expect((await one)?.indicator?.valuePct).toBe(40);
    expect(await two).toBe(await one);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await service.refresh("a")).toEqual(cache.get("a"));
    expect(calls).toEqual(["a"]);
    await vi.advanceTimersByTimeAsync(21_000);
    answer = async () => snapshot(new Date().toISOString(), 30);
    await service.refresh("a");
    expect(calls).toEqual(["a", "a"]);
  });

  it("clears the cache on a null answer", async () => {
    const service = make();
    await service.refresh("a");
    expect(service.get("a")).not.toBeNull();
    await vi.advanceTimersByTimeAsync(31_000);
    answer = async () => null;
    expect(await service.refresh("a")).toBeNull();
    expect(service.get("a")).toBeNull();
  });

  it("logs a failed op by provider and code and keeps the cached snapshot", async () => {
    const service = make();
    await service.refresh("a");
    const kept = service.get("a");
    await vi.advanceTimersByTimeAsync(31_000);
    answer = async () => {
      throw Object.assign(new Error("secret detail"), { code: "timeout" });
    };
    expect(await service.refresh("a")).toBe(kept);
    expect(warns).toHaveLength(1);
    expect(warns[0]).toMatchObject({ provider: "a", code: "timeout" });
    expect(JSON.stringify(warns)).not.toContain("secret");
  });

  it("has() needs the capability and an on provider; providerOn refreshes only with clients", async () => {
    const service = make();
    expect(service.has("a")).toBe(true);
    expect(service.has("b")).toBe(false);
    expect(service.has("c")).toBe(false);
    service.providerOn("a");
    expect(calls).toEqual([]);
    service.clients(1);
    await vi.advanceTimersByTimeAsync(0);
    calls.length = 0;
    cache.set("a", null);
    await vi.advanceTimersByTimeAsync(31_000);
    service.providerOn("a");
    expect(calls).toEqual(["a"]);
    service.stop();
  });
});
