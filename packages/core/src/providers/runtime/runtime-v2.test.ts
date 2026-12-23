/**
 * FB-49 P2: the runtime with v2 plugins in real worker threads (raw envelope modules in a temp
 * dir): hello and welcome, session upserts and their memory-only view, negotiation, restart
 * policy, ping health, op calls with the error map, flood, storage limits and event validation.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProviderInfo } from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ProviderView } from "../../domain/roster.ts";
import {
  ProviderCallError,
  ProviderRuntime,
  type ProviderStorage,
  type ProviderRuntime as Runtime,
  type RuntimeOptions,
  type SessionChange,
} from "./runtime.ts";
import { type Line, recordingLog, sleep, until, V2_PRELUDE } from "./test-support.ts";

const ROOT = "/w/a";

class MemoryStorage implements ProviderStorage {
  readonly data = new Map<string, Map<string, { value: unknown; bytes: number }>>();
  load(provider: string) {
    return new Map(this.data.get(provider) ?? []);
  }
  put(provider: string, key: string, json: string) {
    const map = this.data.get(provider) ?? new Map();
    map.set(key, { value: JSON.parse(json), bytes: Buffer.byteLength(json) });
    this.data.set(provider, map);
  }
  delete(provider: string, key: string) {
    this.data.get(provider)?.delete(key);
  }
}

describe("ProviderRuntime with v2 workers", { timeout: 30_000 }, () => {
  let dir: string;
  let lines: Line[];
  let changes: SessionChange[];
  let offs: string[];
  let updates: ProviderInfo[];
  let events: Array<[string, string, Record<string, unknown>]>;
  let views: Map<string, ProviderView>;
  let storage: MemoryStorage;
  let runtime: Runtime | null;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ah-v2-"));
    lines = [];
    changes = [];
    offs = [];
    updates = [];
    events = [];
    views = new Map();
    storage = new MemoryStorage();
    runtime = null;
  });
  afterEach(async () => {
    await runtime?.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  /** A plugin module: `def` is the source of the object literal passed to `define()`. */
  function plugin(name: string, def: string, prelude = ""): string {
    const path = join(dir, `${name}.mjs`);
    writeFileSync(
      path,
      `${V2_PRELUDE}\nconst ROOT = ${JSON.stringify(ROOT)};\n${prelude}\nexport default define(${def});`,
    );
    return path;
  }

  function run(paths: string[], extra: Partial<RuntimeOptions> = {}): Runtime {
    runtime = new ProviderRuntime({
      specifiers: paths,
      providerOptions: { demo: { color: "red" } },
      log: recordingLog(lines),
      coreVersion: "9.9.9",
      startMs: 3000,
      projects: () => [{ projectId: "prj_A", root: ROOT, ignoredFolders: [], active: true }],
      storage,
      knowsSession: (id) => changes.some((c) => "sessionId" in c && c.sessionId === id),
      onSession: (change) => {
        changes.push(change);
        change.apply?.();
      },
      onOff: (provider) => offs.push(provider),
      onProviderUpdated: (info) => updates.push(info),
      onEvent: (provider, ev, data) => events.push([provider, ev, data]),
      registerView: (provider, view) => views.set(provider, view),
      ...extra,
    });
    runtime.startWorkers();
    return runtime;
  }
  const off = (reason: string) =>
    lines.filter((l) => l.event === "provider_off" && l.fields.reason === reason);
  const stateOf = () => runtime?.info()[0]?.state;

  it("FB-94: settles what a resume plugin did not confirm at its first reconcile", async () => {
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ agentHub: { id: "demo", resume: true } }),
    );
    const resumed: Array<[string, string[]]> = [];
    const path = plugin(
      "resume",
      `{
        manifest: manifest("demo"),
        ops: {
          start: () => ({}),
          reconcile: (args, ctx) => {
            ctx.emit("session.upsert", { sessionId: "kept", cwd: ROOT, state: "idle" });
            return { poll: "ok" };
          },
        },
      }`,
    );
    run([path], {
      onResumed: (provider, confirmed) => resumed.push([provider, [...confirmed]]),
    });
    await until("settled", () => resumed.length > 0);
    expect(resumed).toEqual([["demo", ["demo:kept"]]]);
  });

  it("FB-94: a resume plugin may send a large picture by itself and again for `reconcile`", async () => {
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ agentHub: { id: "demo", resume: true } }),
    );
    const resumed: number[] = [];
    const path = plugin(
      "large",
      `{
        manifest: manifest("demo"),
        ops: {
          start: (args, ctx) => (picture(ctx), {}),
          reconcile: (args, ctx) => (picture(ctx), { poll: "ok" }),
        },
      }`,
      `const picture = (ctx) => {
        for (let i = 0; i < 700; i += 1) {
          ctx.emit("session.upsert", { sessionId: "s" + i, cwd: ROOT, state: "idle" });
        }
      };`,
    );
    run([path], { onResumed: (_provider, confirmed) => resumed.push(confirmed.size) });
    await until("settled", () => resumed.length > 0 || off("flood").length > 0);
    expect(resumed).toEqual([700]);
    expect(offs).toEqual([]);
  });

  it("FB-94: refuses another id than the package declares, and lets its kept sessions sleep", async () => {
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ agentHub: { id: "demo", resume: true } }),
    );
    run([plugin("other", `{ manifest: manifest("other"), ops: { start: () => ({}) } }`)]);
    await until("off", () => off("bad_hello").length > 0);
    expect(offs).toEqual(["demo"]);
  });

  it("FB-94: a plugin that fails under another's declared id leaves that one's sessions", async () => {
    const other = join(dir, "copy");
    mkdirSync(other);
    for (const folder of [dir, other]) {
      writeFileSync(
        join(folder, "package.json"),
        JSON.stringify({ agentHub: { id: "demo", resume: true } }),
      );
    }
    const real = plugin("real", `{ manifest: manifest("demo"), ops: { start: () => ({}) } }`);
    run([real, join(other, "missing.mjs")]);
    await until("off", () => lines.some((l) => l.event === "provider_off"));
    expect(offs).toEqual([]);
  });

  it("FB-94: a v1 plugin with `resume` settles when it has started", async () => {
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ agentHub: { id: "old", resume: true } }),
    );
    const path = join(dir, "v1.mjs");
    writeFileSync(
      path,
      `export default {
        id: "old",
        name: "Old",
        start: (hub) => hub.report({ type: "session", sessionId: "a", cwd: ${JSON.stringify(ROOT)}, state: "idle" }),
      };`,
    );
    const resumed: Array<[string, string[]]> = [];
    run([path], {
      onResumed: (provider, confirmed) => resumed.push([provider, [...confirmed]]),
    });
    await until("settled", () => resumed.length > 0);
    expect(resumed).toEqual([["old", ["old:a"]]]);
  });

  it("hello, welcome, start, and a session upsert admitted with its steer and view", async () => {
    const golden = plugin(
      "golden",
      `{
        manifest: manifest("demo", { capabilities: { sessions: true, models: {}, message: true } }),
        ops: {
          start: () => ({}),
          "models.list": () => { throw new Err("busy", { reason: "warming" }); },
        },
        notes: { welcome: (a, ctx) => {
          ctx.emit("storage.put", { key: "welcome", value: { api: a.api, core: a.coreVersion, locale: a.locale, options: a.options, projects: a.projects.length, stored: a.storage } });
          ctx.emit("session.upsert", { sessionId: "s1", cwd: ROOT, state: "working", title: "T",
            steer: { message: true, interrupt: false, continue: false, stop: false, reason: null },
            model: { value: "m1", displayName: "M1" }, effort: "high", effortSource: "chosen" });
        } },
      }`,
    );
    storage.put("demo", "kept", '{"n":1}');
    const r = run([golden]);
    await until("on", () => stateOf() === "on");
    await until("upsert", () => changes.length > 0);
    expect(changes[0]).toMatchObject({
      provider: "demo",
      kind: "upsert",
      sessionId: "demo:s1",
      data: { cwd: ROOT, state: "working", title: "T" },
    });
    // The memory-only fields never reach the roster record, only the view.
    expect(Object.keys((changes[0] as { data: object }).data)).not.toContain("steer");
    const view = views.get("demo");
    const wire = view?.wire({ sessionId: "demo:s1" } as never);
    expect(wire).toMatchObject({
      steer: { message: true },
      model: { value: "m1" },
      effort: "high",
      effortSource: "chosen",
    });
    expect(view?.wire({ sessionId: "demo:other" } as never).steer.reason).toBe("watch_only");
    r.flushAllStorage();
    expect(storage.data.get("demo")?.get("welcome")?.value).toEqual({
      api: 2,
      core: "9.9.9",
      locale: "uk",
      options: { color: "red" },
      projects: 1,
      stored: { kept: { n: 1 } },
    });
    expect(r.info()[0]).toMatchObject({
      id: "demo",
      name: "Demo demo",
      version: "0.1.0",
      state: "on",
    });
    expect(r.adminInfo()).toEqual([
      {
        index: 0,
        id: "demo",
        name: "Demo demo",
        version: "0.1.0",
        api: 2,
        agent: "demo",
        state: "on",
        offReason: null,
      },
    ]);
    // A plugin's busy result carries its reason through; unknown ids and ops fail in kind.
    await expect(r.call("demo", "models.list", { projectRoot: ROOT })).rejects.toMatchObject({
      code: "busy",
      details: { reason: "warming" },
    });
    await expect(r.call("demo", "diagnose", {})).rejects.toMatchObject({ code: "unknown_op" });
    await expect(r.call("nobody", "diagnose", {})).rejects.toMatchObject({
      code: "unknown_provider",
    });
    expect(lines.filter((l) => l.event === "provider_off")).toEqual([]);
  });

  it("turns session.batch into one change with its origin, and drops an invalid batch whole (P4b-1)", async () => {
    const batcher = plugin(
      "batcher",
      `{
        manifest: manifest("demo"),
        ops: { start: () => ({}) },
        notes: { welcome: (a, ctx) => {
          ctx.emit("session.batch", { origin: { source: "hook:Stop", at: "2026-12-16T10:00:00.000Z", settle: true }, items: [
            { upsert: { sessionId: "a", cwd: ROOT, state: "working", alert: "turn_error", alertAt: "2026-12-16T10:00:00.000Z", kind: "interactive", prompted: true,
              lastActivityAt: "2026-12-16T09:00:00.000Z", display: { title: "Shown", state: "waiting", waitingFor: "x" } } },
            { upsert: { sessionId: "b", cwd: ROOT, state: "idle", backgroundTasks: [] } },
            { ended: { sessionId: "c", state: "asleep" } },
          ] });
          ctx.emit("session.batch", { items: [{ upsert: { sessionId: "z", cwd: ROOT, state: "idle" } }, { upsert: { sessionId: "../bad" } }] });
          ctx.emit("session.batch", { items: Array.from({ length: 501 }, (_, i) => ({ ended: { sessionId: "e" + i, state: "ended" } })) });
        } },
      }`,
    );
    const r = run([batcher]);
    await until("on", () => stateOf() === "on");
    await until("batch", () => changes.length > 0);
    await sleep(100);
    expect(changes).toHaveLength(1);
    const change = changes[0];
    if (change?.kind !== "batch") throw new Error("expected a batch");
    expect(change.origin).toEqual({
      source: "hook:Stop",
      at: Date.parse("2026-12-16T10:00:00.000Z"),
      settle: true,
    });
    expect(change.items.map((i) => [i.kind, i.sessionId])).toEqual([
      ["upsert", "demo:a"],
      ["upsert", "demo:b"],
      ["ended", "demo:c"],
    ]);
    const first = change.items[0];
    expect(first?.kind === "upsert" && first.data).toMatchObject({
      alert: "turn_error",
      alertAt: Date.parse("2026-12-16T10:00:00.000Z"),
      kind: "interactive",
      prompted: true,
      lastActivityAt: Date.parse("2026-12-16T09:00:00.000Z"),
    });
    expect(Object.keys(first?.kind === "upsert" ? first.data : {})).not.toContain("display");
    for (const item of change.items) item.apply?.();
    // The overlay is shown, never stored; the title composes hubTitle, display, stored title.
    const view = views.get("demo");
    const rec = { sessionId: "demo:a", hubTitle: null, title: "stored", live: true } as never;
    expect(view?.wire(rec)).toMatchObject({
      title: "Shown",
      state: "waiting",
      waitingFor: "x",
    });
    expect(view?.wire({ ...(rec as object), hubTitle: "Mine" } as never).title).toBe("Mine");
    // An empty background list is omitted from the wire.
    expect(
      Object.keys(view?.wire({ sessionId: "demo:b", live: true } as never) ?? []),
    ).not.toContain("backgroundTasks");
    // One flood tick per message, not per item; both invalid shapes dropped the whole event (once).
    expect(lines.filter((l) => l.event === "provider_event_invalid")).toHaveLength(1);
    expect(r.info()[0]?.state).toBe("on");
  });

  it("seeds the plugin with its stored sessions in chunks of 500 after welcome (P4b-1)", async () => {
    const seeded = plugin(
      "seeded",
      `{
        manifest: manifest("demo"),
        ops: { start: () => ({}) },
        notes: {
          welcome: (a, ctx) => { ctx.emit("storage.put", { key: "order", value: ["welcome"] }); },
          "sessions.seed": (a, ctx) => {
            ctx.emit("storage.put", { key: "seed" + a.sessions.length + "-" + a.done, value: a.sessions[0] ? a.sessions[0].sessionId : null });
          },
        },
      }`,
    );
    const rows = Array.from({ length: 1001 }, (_, i) => ({ sessionId: "s" + i }) as never);
    const r = run([seeded], { seed: () => rows });
    await until("on", () => stateOf() === "on");
    await until("seed chunks", () => {
      r.flushAllStorage();
      return storage.data.get("demo")?.has("seed1-true") === true;
    });
    const keys = [...(storage.data.get("demo")?.keys() ?? [])];
    expect(keys.filter((k) => k.startsWith("seed")).sort()).toEqual([
      "seed1-true",
      "seed500-false",
    ]);
  });

  it("returns a validated value and refuses one that breaks the schema", async () => {
    const good = plugin(
      "good",
      `{ manifest: manifest("demo"), ops: {
        start: () => ({}),
        "launch.describe": () => ({ available: true, options: [] }),
        "session.stop": () => undefined,
        "usage.refresh": () => ({ nope: 1 }),
      } }`,
    );
    const r = run([good]);
    await until("on", () => stateOf() === "on");
    await expect(r.call("demo", "launch.describe", { projectRoot: ROOT })).resolves.toEqual({
      available: true,
      options: [],
    });
    await expect(
      r.call("demo", "session.stop", { sessionId: "s1", interrupt: false }),
    ).resolves.toEqual({});
    await expect(r.call("demo", "usage.refresh", {})).rejects.toMatchObject({
      code: "invalid_result",
    });
    expect(lines.find((l) => l.event === "provider_result_invalid")?.fields).toEqual({
      provider: "demo",
      op: "usage.refresh",
      code: "invalid_result",
    });
  });

  it("times out an op and rejects pending ops when the worker is gone", async () => {
    const slow = plugin(
      "slow",
      `{ manifest: manifest("demo"), ops: { start: () => ({}), "models.list": () => new Promise(() => {}) } }`,
    );
    const r = run([slow]);
    await until("on", () => stateOf() === "on");
    await expect(
      r.call("demo", "models.list", { projectRoot: ROOT }, { timeoutMs: 100 }),
    ).rejects.toMatchObject({ code: "timeout" });
    const pending = r.call("demo", "models.list", { projectRoot: ROOT }, { timeoutMs: 5000 });
    await r.stop();
    await expect(pending).rejects.toBeInstanceOf(ProviderCallError);
  });

  it("switches off a plugin whose api is too new, with one provider_off line", async () => {
    run([
      plugin("n3", `{ manifest: manifest("newer", { api: 3 }) }`),
      plugin("range", `{ manifest: manifest("ranged", { api: { min: 3, max: 4 } }) }`),
      plugin(
        "ok",
        `{ manifest: manifest("fine", { api: { min: 1, max: 5 } }), ops: { start: () => ({}) } }`,
      ),
    ]);
    await until("two off", () => off("api_unsupported").length >= 2);
    expect(
      off("api_unsupported")
        .map((l) => l.fields.provider)
        .sort(),
    ).toEqual(["newer", "ranged"]);
    await until(
      "fine on",
      () => runtime?.info().some((i) => i.id === "fine" && i.state === "on") === true,
    );
    expect(lines.filter((l) => l.event === "provider_off")).toHaveLength(2);
    expect(runtime?.adminInfo()[0]).toMatchObject({
      id: "newer",
      state: "off",
      offReason: "api_unsupported",
    });
  });

  it("switches off a plugin with an invalid hello, and a second claiming a taken id", async () => {
    run([
      plugin("bad", `{ manifest: { id: "BAD ID" } }`),
      plugin("a", `{ manifest: manifest("same"), ops: { start: () => ({}) } }`),
      plugin("b", `{ manifest: manifest("same"), ops: { start: () => ({}) } }`),
      plugin("c", `{ manifest: manifest("claude"), ops: { start: () => ({}) } }`),
    ]);
    await until("off", () => off("bad_hello").length >= 1 && off("id_taken").length >= 2);
    expect(off("id_taken").map((l) => l.fields.index)).toEqual([2, 3]);
    expect(offs).not.toContain("same");
  });

  it("restarts a crashed worker with a backoff, then switches it off after a crash loop", async () => {
    const crasher = plugin(
      "crash",
      `{ manifest: manifest("demo"), ops: { start: () => ({}) },
         notes: { welcome: (a, ctx) => {
           ctx.emit("session.upsert", { sessionId: "s1", cwd: ROOT, state: "idle" });
           setTimeout(() => { throw new Error("secret crash detail"); }, 30);
         } } }`,
    );
    run([crasher], { restartDelaysMs: [30, 30, 30] });
    await until("loop", () => off("crash_loop").length >= 1);
    expect(lines.filter((l) => l.event === "provider_restarting")).toHaveLength(3);
    expect(lines.filter((l) => l.event === "provider_restarting")[0]?.fields).toMatchObject({
      index: 0,
      provider: "demo",
      reason: "error",
      delayMs: 30,
    });
    expect(offs.length).toBeGreaterThanOrEqual(4);
    expect(updates.map((u) => u.state)).toContain("restarting");
    expect(stateOf()).toBe("off");
    expect(JSON.stringify(lines)).not.toContain("secret crash detail");
    expect(changes.filter((c) => c.kind === "upsert").length).toBe(4);
  });

  it("a worker that crashes once comes back on", async () => {
    const flag = join(dir, "crashed-once");
    const once = plugin(
      "once",
      `{ manifest: manifest("demo"), ops: { start: () => ({}) },
         notes: { welcome: () => {
           if (!existsSync(FLAG)) { writeFileSync(FLAG, "x"); setTimeout(() => { throw new Error("boom"); }, 20); }
         } } }`,
      `import { existsSync, writeFileSync } from "node:fs";\nconst FLAG = ${JSON.stringify(flag)};`,
    );
    run([once], { restartDelaysMs: [30, 30, 30] });
    await until("restarting", () => updates.some((u) => u.state === "restarting"));
    await until("on again", () => stateOf() === "on" && offs.length === 1);
    expect(lines.filter((l) => l.event === "provider_off")).toEqual([]);
  });

  it("treats three missed pings as a crash", async () => {
    const hang = plugin(
      "hang",
      `{ manifest: manifest("demo"), ops: { start: () => ({}) },
         notes: { welcome: () => { setTimeout(() => { for (;;) {} }, 60); } } }`,
    );
    run([hang], { pingMs: 40, pingAnswerMs: 30, restartDelaysMs: [60_000, 60_000, 60_000] });
    await until("hung", () =>
      lines.some((l) => l.event === "provider_restarting" && l.fields.reason === "hung"),
    );
    expect(stateOf()).toBe("restarting");
    expect(offs).toEqual(["demo"]);
  });

  it("switches off a worker that floods, and honours a lower manifest limit", async () => {
    run([
      plugin(
        "flood",
        `{ manifest: manifest("demo"), ops: { start: () => ({}) },
           notes: { welcome: (a, ctx) => { for (let i = 0; i < 1500; i += 1) ctx.emit("load.sample", { cpuMs: 1 }); } } }`,
      ),
    ]);
    await until("flood", () => off("flood").length >= 1);
    expect(offs).toEqual(["demo"]);
    await runtime?.stop();
    lines.length = 0;
    offs.length = 0;
    run([
      plugin(
        "low",
        `{ manifest: manifest("low", { limits: { eventsPer10s: 5 } }), ops: { start: () => ({}) },
           notes: { welcome: (a, ctx) => { for (let i = 0; i < 10; i += 1) ctx.emit("load.sample", { cpuMs: 1 }); } } }`,
      ),
    ]);
    await until("low flood", () => off("flood").length >= 1);
    expect(runtime?.loadCpuMs("low")).toBeLessThanOrEqual(5);
  });

  it("drops invalid events and logs them once per plugin and event name", async () => {
    const bad = plugin(
      "bad",
      `{ manifest: manifest("demo"), ops: { start: () => ({}) },
         notes: { welcome: (a, ctx) => {
           ctx.emit("session.upsert", { sessionId: "x/y", cwd: ROOT, state: "idle" });
           ctx.emit("session.upsert", { sessionId: "nocwd", state: "idle" });
           ctx.emit("session.upsert", { sessionId: "nocwd2", state: "idle" });
           ctx.emit("nope.event", {});
           ctx.emit("nope.event", {});
           ctx.emit("notice", { code: "BAD CODE", tone: "info", active: true });
           ctx.emit("notice", { code: "BAD CODE", tone: "info", active: true });
           ctx.emit("notice", { code: "huge", tone: "info", active: true, args: { big: "x".repeat(300000) } });
           ctx.emit("session.upsert", { sessionId: "ok", cwd: ROOT, state: "idle" });
         } } }`,
    );
    run([bad]);
    await until("valid", () => changes.length > 0);
    await sleep(100);
    expect(changes.map((c) => c.sessionId)).toEqual(["demo:ok"]);
    const invalid = lines.filter((l) => l.event === "provider_event_invalid").map((l) => l.fields);
    expect(invalid).toEqual([
      { provider: "demo", ev: "session.upsert" },
      { provider: "demo", ev: "nope.event" },
      { provider: "demo", ev: "notice" },
    ]);
    expect(lines.filter((l) => l.event === "provider_event_too_large")).toHaveLength(1);
    expect(JSON.stringify(lines)).not.toContain("BAD CODE");
  });

  it("applies notices, capability changes, usage, turn events and the context throttle", async () => {
    const usage = {
      panel: { title: "T", sections: [] },
      fetchedAt: "2026-12-15T10:00:00.000Z",
      refreshable: false,
    };
    const rich = plugin(
      "rich",
      `{ manifest: manifest("demo"), ops: { start: () => ({}) },
         notes: { welcome: (a, ctx) => {
           ctx.emit("session.upsert", { sessionId: "s1", cwd: ROOT, state: "idle",
             context: { usedTokens: 1, limitTokens: 10, pct: 10, approximate: false, at: "2026-12-15T10:00:00.000Z" } });
           ctx.emit("session.upsert", { sessionId: "s1",
             context: { usedTokens: 2, limitTokens: 10, pct: 20, approximate: false, at: "2026-12-15T10:00:01.000Z" } });
           ctx.emit("notice", { code: "poll_failing", tone: "warn", active: true, args: { n: "1" } });
           ctx.emit("capabilities.changed", { capabilities: { sessions: true, message: true } });
           ctx.emit("usage.updated", ${JSON.stringify(usage)});
           ctx.emit("turn.started", { sessionId: "s1", at: "2026-12-15T10:00:00.000Z" });
         } } }`,
    );
    const usages: unknown[] = [];
    const r = run([rich], { onUsage: (provider, snapshot) => usages.push([provider, snapshot]) });
    await until("turn event", () => events.length > 0);
    expect(events[0]).toEqual([
      "demo",
      "turn.started",
      { sessionId: "demo:s1", at: "2026-12-15T10:00:00.000Z" },
    ]);
    const view = views.get("demo");
    const wired = view?.wire({ sessionId: "demo:s1" } as never) as
      | { context?: { usedTokens: number } }
      | undefined;
    expect(wired?.context?.usedTokens).toBe(1);
    expect(r.info()[0]?.notices).toEqual([
      { code: "poll_failing", tone: "warn", args: { n: "1" } },
    ]);
    expect(r.info()[0]?.capabilities).toEqual({ sessions: true, message: true });
    expect(r.usage("demo")).toEqual(usage);
    expect(usages).toEqual([["demo", usage]]);
    // FB-49 P8: a refresh result is adopted (and null clears it) through `setUsage`.
    r.setUsage("demo", null);
    expect(r.usage("demo")).toBeNull();
    r.setUsage("demo", usage as never);
    expect(r.usage("demo")).toEqual(usage);
    expect(usages).toHaveLength(3);
    r.setUsage("unknown", null);
    expect(usages).toHaveLength(3);
    expect(updates.length).toBeGreaterThan(0);
  });

  it("refuses storage over the limits and writes the rest behind", async () => {
    const big = "x".repeat(20 * 1024);
    for (let i = 0; i < 10_000; i += 1) storage.put("demo", `k${i}`, "1");
    const store = plugin(
      "store",
      `{ manifest: manifest("demo"), ops: { start: () => ({}) },
         notes: { welcome: (a, ctx) => {
           ctx.emit("storage.put", { key: "big", value: ${JSON.stringify(big)} });
           ctx.emit("storage.put", { key: "one-more", value: 1 });
           ctx.emit("storage.put", { key: "k5", value: 2 });
           ctx.emit("storage.delete", { key: "k6" });
         } } }`,
    );
    const r = run([store]);
    await until(
      "refusals",
      () => lines.filter((l) => l.event === "provider_storage_refused").length >= 2,
    );
    await sleep(100);
    r.flushAllStorage();
    expect(
      lines.filter((l) => l.event === "provider_storage_refused").map((l) => l.fields),
    ).toEqual([
      { provider: "demo", code: "value_too_large" },
      { provider: "demo", code: "too_many_keys" },
    ]);
    const kept = storage.data.get("demo");
    expect(kept?.get("k5")?.value).toBe(2);
    expect(kept?.has("k6")).toBe(false);
    expect(kept?.has("big")).toBe(false);
    expect(kept?.has("one-more")).toBe(false);
  });

  it("starts nothing for a specifier that does not resolve", async () => {
    const r = run(["no-such-provider-package-xyz"]);
    await sleep(100);
    expect(off("resolve_failed")).toHaveLength(1);
    expect(r.adminInfo()[0]).toMatchObject({ index: 0, state: "off", offReason: "resolve_failed" });
    expect(r.info()).toEqual([]);
  });

  it("lists a built-in entry without loading anything, and reserves its id", async () => {
    const builtin: ProviderInfo = {
      id: "claude",
      name: "Claude Code",
      version: "1.2.3",
      state: "on",
      capabilities: { sessions: true },
      texts: {},
      notices: [],
    };
    const r = run(
      [
        "@agent-hub/provider-claude",
        plugin("c", `{ manifest: manifest("claude"), ops: { start: () => ({}) } }`),
      ],
      { builtins: { "@agent-hub/provider-claude": builtin } },
    );
    await until("claimed", () => off("id_taken").length >= 1);
    expect(r.info()).toEqual([builtin]);
    expect(r.adminInfo()[0]).toMatchObject({ id: "claude", version: "1.2.3", state: "on" });
    expect(await r.capabilities("claude")).toEqual({ sessions: true });
    // The built-in has no transport.
    await expect(r.call("claude", "diagnose", {})).rejects.toMatchObject({ code: "unknown_op" });
  });

  it("matches a plugin's projectMarkers against the project root, by existence only", async () => {
    writeFileSync(join(dir, "DEMO.md"), "");
    const marked = plugin(
      "marked",
      `{ manifest: manifest("demo", { projectMarkers: [".demo", "DEMO.md", "*.demo"] }), ops: { start: () => ({}) } }`,
    );
    const r = run([marked], {
      projects: () => [
        { projectId: "prj_A", root: dir, ignoredFolders: [], active: true },
        { projectId: "prj_B", root: join(dir, "missing"), ignoredFolders: [], active: true },
      ],
    });
    await until("on", () => stateOf() === "on");
    expect(r.markersMatch("prj_A", "demo")).toBe(true);
    expect(r.markersMatch("prj_B", "demo")).toBe(false);
    expect(r.markersMatch("prj_A", "nobody")).toBe(false);
    expect(JSON.stringify(lines)).not.toContain("DEMO.md");
  });
  it("sends a one-way note to a plugin and forwards its conversation and artifact events with core ids", async () => {
    const watcher = plugin(
      "watcher",
      `{ manifest: manifest("demo"), ops: { start: () => ({}) },
        notes: { "conversation.watch": (a, ctx) => {
          ctx.emit("conversation.changed", { sessionId: a.sessionId, reset: a.on });
          ctx.emit("artifact.shared", { sessionId: a.sessionId, path: "/w/a/x.md", title: "X" });
        } } }`,
    );
    const r = run([watcher]);
    await until("on", () => stateOf() === "on");
    r.note("demo", "conversation.watch", { sessionId: "s1", on: true });
    await until("events", () => events.length >= 2);
    expect(events).toEqual([
      ["demo", "conversation.changed", { sessionId: "demo:s1", reset: true }],
      ["demo", "artifact.shared", { sessionId: "demo:s1", path: "/w/a/x.md", title: "X" }],
    ]);
    // A note to a provider that is not connected is dropped silently.
    expect(() =>
      r.note("nobody", "conversation.watch", { sessionId: "s1", on: false }),
    ).not.toThrow();
  });

  describe("workers resync after the Mac wakes (FB-49 P13)", () => {
    const traceOf = (name: string) => {
      const file = join(dir, `${name}.trace`);
      return existsSync(file)
        ? readFileSync(file, "utf8")
            .split("\n")
            .filter(Boolean)
            .map((line) => JSON.parse(line) as { trigger: string; budgetMs: number })
        : [];
    };
    const tracing = (name: string, reconcile: string) =>
      plugin(
        name,
        `{ manifest: manifest("demo"), ops: { start: () => ({}), reconcile: ${reconcile} } }`,
        `import { appendFileSync } from "node:fs";\nconst TRACE = ${JSON.stringify(join(dir, `${name}.trace`))};`,
      );
    const failures = () => lines.filter((l) => l.event === "provider_worker_reconcile_failed");
    /** An info-level recorder: the failure of a worker's resync is logged at info. */
    const infoLog = () => ({
      debug() {},
      info: (event: string, fields?: Record<string, unknown>) =>
        lines.push({ level: "info", event, fields: fields ?? {} }),
      warn: (event: string, fields?: Record<string, unknown>) =>
        lines.push({ level: "warn", event, fields: fields ?? {} }),
      error: (event: string, fields?: Record<string, unknown>) =>
        lines.push({ level: "error", event, fields: fields ?? {} }),
      stderrOnly() {},
    });

    it("sends reconcile on wake with the same budget, never on start, and never waits for the answer", async () => {
      const hang = tracing(
        "hang",
        `(args) => { appendFileSync(TRACE, JSON.stringify(args) + "\\n"); return new Promise(() => {}); }`,
      );
      const r = run([hang], { log: infoLog() as never });
      await until("on", () => stateOf() === "on");
      const started = Date.now();
      // A worker that never answers neither delays the core's reconcile nor changes its poll.
      await expect(r.reconcile("start", 4000)).resolves.toBe("skipped");
      await expect(r.reconcile("wake", 4000)).resolves.toBe("skipped");
      expect(Date.now() - started).toBeLessThan(1500);
      await until("the worker saw it", () => traceOf("hang").length === 1);
      expect(traceOf("hang")).toEqual([{ trigger: "wake", budgetMs: 4000 }]);
      expect(stateOf()).toBe("on");
    });

    it("a worker without the op, one that throws and one that times out are logged by code, not restarted", async () => {
      const none = plugin("none", `{ manifest: manifest("none"), ops: { start: () => ({}) } }`);
      const boom = plugin(
        "boom",
        `{ manifest: manifest("boom"), ops: { start: () => ({}), reconcile: () => { throw new Err("internal"); } } }`,
      );
      const slow = plugin(
        "slow",
        `{ manifest: manifest("slow"), ops: { start: () => ({}), reconcile: () => new Promise(() => {}) } }`,
      );
      const r = run([none, boom, slow], { log: infoLog() as never });
      await until("all on", () => r.info().every((p) => p.state === "on") && r.info().length === 3);
      await expect(r.reconcile("wake", 20)).resolves.toBe("skipped");
      await until("three failures", () => failures().length === 3, 4000);
      const byProvider = Object.fromEntries(failures().map((l) => [l.fields.provider, l.fields]));
      expect(byProvider).toEqual({
        none: { provider: "none", code: "unknown_op" },
        boom: { provider: "boom", code: "internal" },
        slow: { provider: "slow", code: "timeout" },
      });
      // Nobody restarted, switched off or counted as a crash.
      expect(r.info().map((p) => p.state)).toEqual(["on", "on", "on"]);
      expect(
        lines.filter((l) => l.event === "provider_off" || l.event === "provider_restarting"),
      ).toEqual([]);
      expect(offs).toEqual([]);
    });

    it("a worker that is off gets nothing", async () => {
      const bad = plugin("bad", `{ manifest: { id: "x!" }, ops: {} }`);
      const r = run([bad], { log: infoLog() as never });
      await until(
        "off",
        () => offs.length + lines.filter((l) => l.event === "provider_off").length > 0,
      );
      await expect(r.reconcile("wake", 50)).resolves.toBe("skipped");
      await sleep(100);
      expect(failures()).toEqual([]);
    });
  });
});
