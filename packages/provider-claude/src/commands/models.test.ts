/** FB-68: deriving the picker list from the SDK's model rows, and the per-cwd cache. */
import { describe, expect, it, vi } from "vitest";
import {
  deriveProjectModels,
  MODELS_CACHE_TTL_MS,
  ProjectModelsService,
  type RawProjectModels,
} from "./models.ts";

const RAW: RawProjectModels = {
  models: [
    { value: "default", resolvedModel: "m-a", displayName: "Default", supportsEffort: true },
    {
      value: "a",
      resolvedModel: "m-a",
      displayName: "Alpha",
      description: "d",
      supportsEffort: true,
      supportedEffortLevels: ["low", "high", "bogus"],
    },
    { value: "a2", resolvedModel: "m-a", displayName: "Alpha again", supportsEffort: true },
    { value: "b", resolvedModel: "m-b", displayName: "Beta", supportsEffort: false },
    { value: "c", displayName: "Gamma" },
    { value: "", displayName: "broken" },
    "junk",
  ],
  applied: { model: "m-a", effort: "high" },
};

describe("deriveProjectModels", () => {
  it("drops the default alias, marks one default by resolved model and keeps valid effort levels", () => {
    const { models, defaultEffort } = deriveProjectModels(RAW);
    expect(defaultEffort).toBe("high");
    expect(models.map((m) => [m.value, m.isDefault, m.effortLevels])).toEqual([
      ["a", true, ["low", "high"]],
      ["a2", false, []],
      ["b", false, []],
      ["c", false, []],
    ]);
    expect(models[0]?.description).toBe("d");
  });

  it("marks no default without applied settings, and survives odd input", () => {
    const { models, defaultEffort } = deriveProjectModels({ models: RAW.models });
    expect(models.some((m) => m.isDefault)).toBe(false);
    expect(defaultEffort).toBeNull();
    expect(deriveProjectModels({ models: "x", applied: 5 })).toEqual({
      models: [],
      defaultEffort: null,
      resolvedNames: {},
    });
  });
});

describe("ProjectModelsService", () => {
  it("FB-103: names a model from the project root's list when the folder has none", () => {
    const warm = vi.fn(async () => undefined);
    const service = new ProjectModelsService({ warm });
    expect(service.displayName("/p/sub", "m-b", "/p")).toBe("m-b");
    service.record("/p", RAW);
    expect(service.displayName("/p/sub", "m-b", "/p")).toBe("Beta");
    expect(service.displayName("/p/sub", "m-b")).toBe("m-b");
    expect(service.displayName("/p/sub", "mystery", "/p")).toBe("mystery");
    expect(warm).not.toHaveBeenCalled();
  });

  function setup(report: boolean) {
    let now = 1_000_000;
    const warmed: string[] = [];
    const service: ProjectModelsService = new ProjectModelsService({
      warm: async (cwd) => {
        warmed.push(cwd);
        if (report) service.record(cwd, RAW);
      },
      now: () => now,
      ttlMs: 60_000,
    });
    return { service, warmed, tick: (ms: number) => (now += ms) };
  }

  it("warms once per cwd, then serves the cache until the TTL passes", async () => {
    const { service, warmed, tick } = setup(true);
    expect((await service.get("/w")).source).toBe("listing");
    expect((await service.get("/w")).source).toBe("cache");
    expect(warmed).toEqual(["/w"]);
    tick(60_001);
    expect((await service.get("/w")).source).toBe("listing");
    expect(warmed).toEqual(["/w", "/w"]);
    await service.get("/other");
    expect(warmed).toEqual(["/w", "/w", "/other"]);
  });

  it("answers none when the run reports nothing or fails", async () => {
    const { service } = setup(false);
    expect(await service.get("/w")).toEqual({
      source: "none",
      fetchedAt: null,
      models: [],
      defaultEffort: null,
    });
    const failing = new ProjectModelsService({
      warm: () => Promise.reject(new Error("boom")),
    });
    expect((await failing.get("/w")).source).toBe("none");
  });

  it("FB-84: a failed refresh answers the stale list instead of none", async () => {
    let at = 1_000_000;
    let fail = false;
    const holder: { service?: ProjectModelsService } = {};
    const service = new ProjectModelsService({
      now: () => at,
      warm: async () => {
        if (fail) throw new Error("boom");
        holder.service?.record("/w", RAW);
      },
    });
    holder.service = service;
    expect((await service.get("/w")).source).toBe("listing");
    fail = true;
    at += MODELS_CACHE_TTL_MS + 1;
    const answer = await service.get("/w");
    expect(answer.source).toBe("cache");
    expect(answer.models.length).toBeGreaterThan(0);
  });

  it("FB-84: refresh skips a fresh cache and tells the warm-up", async () => {
    const calls: Array<boolean | undefined> = [];
    const holder: { service?: ProjectModelsService } = {};
    const service = new ProjectModelsService({
      warm: async (_cwd, refresh) => {
        calls.push(refresh);
        holder.service?.record("/w", RAW);
      },
    });
    holder.service = service;
    await service.get("/w");
    await service.get("/w");
    await service.get("/w", { refresh: true });
    expect(calls).toEqual([false, true]);
  });

  it("FB-95: a list read without the project's settings is read again once the folder is trusted", async () => {
    const calls: Array<boolean | undefined> = [];
    const holder: { service?: ProjectModelsService } = {};
    const service = new ProjectModelsService({
      warm: async (_cwd, _refresh, full) => {
        calls.push(full);
        holder.service?.record("/w", { ...RAW, full: full === true });
      },
    });
    holder.service = service;
    await service.get("/w", { full: false });
    await service.get("/w", { full: false });
    await service.get("/w", { full: true });
    await service.get("/w", { full: true });
    await service.get("/w", { full: false });
    expect(calls).toEqual([false, true]);
  });
});
