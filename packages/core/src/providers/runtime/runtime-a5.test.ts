/**
 * FB-94 A5: what the protocol carries of a plugin's health, log, load, census, folders and hook
 * port, and what only a first-party package may send.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_HEALTH, EventTypes } from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HealthState } from "../../domain/health.ts";
import { EventBus } from "../../events/bus.ts";
import type { Logger } from "../../log.ts";
import { ProviderRuntime, type RuntimeOptions } from "./runtime.ts";
import { type Line, until, V2_PRELUDE } from "./test-support.ts";

/** Sends one of each on `start`. */
const DEF = (id: string) => `{
  manifest: manifest(${JSON.stringify(id)}),
  ops: {
    prepare: () => ({ hookPort: 4321 }),
    census: () => ({ seen: 2 }),
    start: (_a, ctx) => {
      ctx.emit("health.changed", { health: { agentsPoll: "failing" } });
      ctx.emit("load.sample", { cpuMs: null, events: 3 });
      ctx.emit("commands.changed", { sessionId: "s1", fetchedAt: "2026-12-23T00:00:00.000Z" });
      ctx.emit("log", { level: "warn", event: "a_code", fields: {
        code: "ENOENT", count: 2, ok: false, path: "/Users/x/secret", text: "two words",
        at: "2000", event: "core_ready", level: "debug",
      } });
      return {};
    },
  },
  notes: { welcome: (a, ctx) => {
    ctx.emit("storage.put", { key: "welcome", value: {
      dataDir: a.dataDir, uploadsDir: a.uploadsDir, dev: a.dev } });
  } },
}`;

describe("ProviderRuntime: health, log, load, folders (FB-94)", { timeout: 20_000 }, () => {
  let dir: string;
  let lines: Line[];
  let stored: Map<string, unknown>;
  let health: unknown[];
  let loads: unknown[];
  let events: Array<[string, string, Record<string, unknown>]>;
  let runtime: ProviderRuntime | null;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ah-a5-"));
    lines = [];
    stored = new Map();
    health = [];
    loads = [];
    events = [];
    runtime = null;
  });
  afterEach(async () => {
    await runtime?.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  function pkg(name: string, agentHub: Record<string, unknown> | null, def: string): string {
    const base = join(dir, name);
    mkdirSync(base);
    writeFileSync(
      join(base, "package.json"),
      JSON.stringify({ name, type: "module", ...(agentHub ? { agentHub } : {}) }),
    );
    const file = join(base, "index.mjs");
    writeFileSync(file, `${V2_PRELUDE}\nexport default define(${def});`);
    return file;
  }

  const log = (): Logger => {
    const write = (level: string) => (event: string, fields?: object) => {
      lines.push({ level, event, fields: (fields ?? {}) as Record<string, unknown> });
    };
    return {
      debug: write("debug"),
      info: write("info"),
      warn: write("warn"),
      error: write("error"),
      stderrOnly() {},
    };
  };

  async function boot(paths: string[], extra: Partial<RuntimeOptions> = {}) {
    runtime = new ProviderRuntime({
      specifiers: paths,
      providerOptions: {},
      log: log(),
      coreVersion: "1.0.0",
      hubPackagesDir: dir,
      projects: () => [],
      dirs: { home: join(dir, "home"), uploads: join(dir, "home", "uploads"), dev: true },
      storage: {
        load: () => new Map(),
        put: (provider, key, json) => void stored.set(`${provider}/${key}`, JSON.parse(json)),
        delete: () => {},
      },
      onSession: () => {},
      onOff: () => {},
      onHealth: (_provider, data) => health.push(data),
      onLoad: (_provider, data) => loads.push(data),
      onEvent: (provider, ev, data) => events.push([provider, ev, data]),
      ...extra,
    });
    await runtime.loadFirstParty();
    await runtime.prepare();
    await runtime.startInline();
    runtime.startWorkers();
    await until("events", () => events.length > 0 && lines.some((l) => l.fields.code === "ENOENT"));
    runtime.flushAllStorage();
    return runtime;
  }

  it("a first-party plugin: its own lines, health, load, hook port and the hub's home", async () => {
    const file = pkg("fp", { firstParty: true, dataDir: "home", unprefixedIds: true }, DEF("demo"));
    const r = await boot([file]);
    expect(r.hookPort()).toBe(4321);
    expect(await r.call("demo", "census", {})).toEqual({ seen: 2 });
    expect(health).toEqual([{ health: { agentsPoll: "failing" } }]);
    expect(loads).toEqual([{ cpuMs: null, events: 3 }]);
    expect(events).toEqual([
      ["demo", "commands.changed", { sessionId: "s1", fetchedAt: "2026-12-23T00:00:00.000Z" }],
    ]);
    // Its own event name; a string that is no code and the line's own keys are left out.
    expect(lines.filter((l) => l.event === "a_code")).toEqual([
      { level: "warn", event: "a_code", fields: { code: "ENOENT", count: 2, ok: false } },
    ]);
    expect(stored.get("demo/welcome")).toEqual({
      dataDir: join(dir, "home"),
      uploadsDir: join(dir, "home", "uploads"),
      dev: true,
    });
  });

  it("another plugin: marked lines, its own folder, no health and no hub figures", async () => {
    const file = pkg("third", { dataDir: "home" }, DEF("demo"));
    const r = await boot([file]);
    expect(r.hookPort()).toBe(0);
    expect(health).toEqual([]);
    expect(loads).toEqual([]);
    expect(lines.some((l) => l.event === "a_code")).toBe(false);
    expect(lines.find((l) => l.event === "plugin_log")?.fields).toEqual({
      code: "ENOENT",
      count: 2,
      ok: false,
      provider: "demo",
      pluginEvent: "a_code",
    });
    expect(events[0]?.[2]).toMatchObject({ sessionId: "demo:s1" });
    const own = join(dir, "home", "plugins", "demo");
    expect(stored.get("demo/welcome")).toMatchObject({ dataDir: own });
    expect(existsSync(own)).toBe(true);
  });

  it("another plugin's lines are rate limited", async () => {
    const def = `{
      manifest: manifest("demo"),
      ops: { start: (_a, ctx) => {
        for (let i = 0; i < 150; i += 1) ctx.emit("log", { level: "info", event: "tick" });
        ctx.emit("turn.started", { sessionId: "s1", at: "2026-12-23T00:00:00.000Z" });
        ctx.emit("log", { level: "warn", event: "last", fields: { code: "ENOENT" } });
        return {};
      } },
    }`;
    runtime = new ProviderRuntime({
      specifiers: [pkg("loud", null, def)],
      providerOptions: {},
      log: log(),
      coreVersion: "1.0.0",
      hubPackagesDir: dir,
      projects: () => [],
      onSession: () => {},
      onOff: () => {},
      onEvent: (provider, ev, data) => events.push([provider, ev, data]),
    });
    runtime.startWorkers();
    await until("done", () => events.length > 0);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(lines.filter((l) => l.event === "plugin_log")).toHaveLength(100);
    expect(lines.filter((l) => l.event === "plugin_log_limited")).toHaveLength(1);
  });
});

describe("HealthState (FB-94)", () => {
  it("answers the default without `remote` while no plugin reports health", () => {
    const health = new HealthState(new EventBus({ epoch: "ep_01J9Z3K5V7X8Y9Z0A1B2C3D4E5" }));
    health.setRemote({
      state: "notConfigured",
      reason: null,
      fix: null,
      checkedAt: "2026-12-23T00:00:00.000Z",
    } as never);
    expect(health.current()).toEqual(DEFAULT_HEALTH);
    health.apply({ health: {}, quiet: true });
    expect(health.current().remote).toBeDefined();
  });

  it("merges parts, publishes all but quiet ones, and keeps `remote` for itself", () => {
    const bus = new EventBus({ epoch: "ep_01J9Z3K5V7X8Y9Z0A1B2C3D4E5" });
    const published: unknown[] = [];
    bus.subscribe((event) => {
      if (event.type === EventTypes.healthUpdated) published.push(event.data);
    });
    const health = new HealthState(bus);
    health.apply({ health: { lastPollAt: "2026-12-23T00:00:00.000Z" }, quiet: true });
    expect(published).toEqual([]);
    const remote = { state: "ok", reason: null, fix: null, checkedAt: "2026-12-23T00:00:00.000Z" };
    health.setRemote(remote as never);
    expect(health.current()).toMatchObject({ remote });
    health.apply({ health: { swttch: "ok", remote: { state: "down" } as never } });
    expect(published).toHaveLength(2);
    expect(health.current()).toMatchObject({
      agentsPoll: "ok",
      swttch: "ok",
      lastPollAt: "2026-12-23T00:00:00.000Z",
      remote,
    });
  });
});
