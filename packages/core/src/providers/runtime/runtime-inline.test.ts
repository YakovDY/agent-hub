/**
 * FB-49 P2: first-party plugins on the inline transport: loaded on the core's thread, the boot
 * phases (hello, prepare, reconcile, start, stop), unprefixed ids, the `required` lock rule,
 * flood exemption, and the JSON round trip that keeps inline honest.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Membership } from "../../domain/membership.ts";
import { Roster } from "../../domain/roster.ts";
import { inlineChannel, jsonRoundTrip } from "./channel.ts";
import { ProviderRuntime, RuntimeBootError, type SessionChange } from "./runtime.ts";
import { type Line, recordingLog, sleep, until, V2_PRELUDE } from "./test-support.ts";

const ROOT = "/w/a";

describe("ProviderRuntime with a first-party inline plugin", { timeout: 20_000 }, () => {
  let dir: string;
  let lines: Line[];
  let changes: SessionChange[];
  let offs: string[];
  let runtime: ProviderRuntime | null;
  const trace = (globalThis as { __inlineTrace?: string[] }).__inlineTrace ?? [];
  (globalThis as { __inlineTrace?: string[] }).__inlineTrace = trace;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ah-inline-"));
    lines = [];
    changes = [];
    offs = [];
    runtime = null;
    trace.length = 0;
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
    writeFileSync(
      file,
      `${V2_PRELUDE}\nconst ROOT = ${JSON.stringify(ROOT)};\nconst T = globalThis.__inlineTrace;\nexport default define(${def});`,
    );
    return file;
  }

  function make(paths: string[]): ProviderRuntime {
    runtime = new ProviderRuntime({
      specifiers: paths,
      providerOptions: {},
      log: recordingLog(lines),
      coreVersion: "1.0.0",
      startMs: 2000,
      hubPackagesDir: dir,
      projects: () => [],
      seed: (provider) => (provider === "demo" ? [{ sessionId: "old" } as never] : []),
      onSession: (change) => changes.push(change),
      onOff: (provider) => offs.push(provider),
    });
    return runtime;
  }

  const DEF = (id: string, extra = "") => `{
    manifest: manifest(${JSON.stringify(id)}),
    ops: {
      prepare: () => { T.push("prepare"); return {}; },
      reconcile: (a) => { T.push("reconcile:" + a.trigger); return { poll: "ok" }; },
      start: () => { T.push("start"); return {}; },
      stop: (a) => { T.push("stop:" + a.graceMs); return {}; },
      ${extra}
    },
    notes: { "sessions.seed": (a) => { T.push("seed:" + a.sessions.map((r) => r.sessionId).join(",") + ":" + a.done); },
    welcome: (a, ctx) => {
      T.push("welcome");
      ctx.emit("session.upsert", { sessionId: "s1", cwd: ROOT, state: "idle" });
    } },
  }`;

  it("runs the boot phases in order and stops with the grace", async () => {
    const file = pkg("fp", { firstParty: true }, DEF("demo"));
    const r = make([file]);
    await r.loadFirstParty();
    expect(r.info()[0]?.state).toBe("starting");
    await r.prepare();
    await r.reconcile("start", 1000);
    await r.startInline();
    expect(trace).toEqual(["welcome", "seed:old:true", "prepare", "reconcile:start", "start"]);
    expect(r.info()[0]).toMatchObject({ id: "demo", state: "on" });
    expect(changes[0]).toMatchObject({ sessionId: "demo:s1", kind: "upsert" });
    await r.stop();
    expect(trace.at(-1)).toBe("stop:2000");
    expect(lines).toEqual([]);
  });

  it("hands the in-process services to a first-party inline module as connect's second argument (P4)", async () => {
    const base = join(dir, "svc");
    mkdirSync(base);
    writeFileSync(
      join(base, "package.json"),
      JSON.stringify({ name: "svc", type: "module", agentHub: { firstParty: true } }),
    );
    const file = join(base, "index.mjs");
    writeFileSync(
      file,
      `${V2_PRELUDE}
const T = globalThis.__inlineTrace;
const inner = define({ manifest: manifest("svc"), ops: { start: () => ({}) } });
export default { api: 2, connect(channel, services) { T.push("services:" + (services && services.token)); inner.connect(channel); } };`,
    );
    runtime = new ProviderRuntime({
      specifiers: [file],
      providerOptions: {},
      log: recordingLog(lines),
      coreVersion: "1.0.0",
      startMs: 2000,
      hubPackagesDir: dir,
      projects: () => [],
      onSession: (change) => changes.push(change),
      onOff: (provider) => offs.push(provider),
      inlineServices: (specifier) => (specifier === file ? { token: "T1" } : undefined),
    });
    await runtime.loadFirstParty();
    expect(trace).toEqual(["services:T1"]);
    expect(runtime.info()[0]).toMatchObject({ id: "svc" });
  });

  it("keeps unprefixed ids and may take the reserved id only as the first-party unprefixed plugin", async () => {
    const file = pkg("fp", { firstParty: true, unprefixedIds: true }, DEF("claude"));
    const other = pkg("fp2", { firstParty: true, unprefixedIds: true }, DEF("second"));
    const r = make([file, other]);
    await r.loadFirstParty();
    await r.startInline();
    expect(changes.map((c) => c.sessionId)).toEqual(["s1", "second:s1"]);
    expect(r.coreSessionId("claude", "s1")).toBe("s1");
    expect(r.ownSessionId("claude", "s1")).toBe("s1");
    expect(r.coreSessionId("second", "s1")).toBe("second:s1");
    expect(r.ownSessionId("second", "claude:s1")).toBeNull();
  });

  it("ignores required and unprefixedIds on a package that is not first-party", async () => {
    // `agentHub` claims privileges but not `firstParty`: a worker plugin, so `claude` stays reserved.
    const claim = pkg(
      "claim",
      { required: true, unprefixedIds: true },
      `{ manifest: manifest("claude"), ops: { start: () => ({}) } }`,
    );
    const r = make([claim]);
    await r.loadFirstParty();
    r.startWorkers();
    await until("id taken", () => lines.some((l) => l.fields.reason === "id_taken"));
    expect(r.adminInfo()[0]).toMatchObject({ state: "off", offReason: "id_taken" });
  });

  it("maps lock_held of a required plugin to a boot error, and any other failure to fatal", async () => {
    const lock = pkg(
      "lock",
      { firstParty: true, required: true },
      `{ manifest: manifest("demo"), ops: { prepare: () => { throw new Err("lock_held"); } } }`,
    );
    const r = make([lock]);
    await r.loadFirstParty();
    await expect(r.prepare()).rejects.toMatchObject({ kind: "lock_held" });
    await r.stop();
    const fail = pkg(
      "fail",
      { firstParty: true, required: true },
      `{ manifest: manifest("demo2"), ops: { prepare: () => { throw new Err("prepare_failed"); } } }`,
    );
    const r2 = make([fail]);
    await r2.loadFirstParty();
    const error = await r2.prepare().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RuntimeBootError);
    expect((error as RuntimeBootError).kind).toBe("fatal");
  });

  it("switches off an optional plugin whose prepare fails", async () => {
    const soft = pkg(
      "soft",
      { firstParty: true },
      `{ manifest: manifest("demo"), ops: { prepare: () => { throw new Err("prepare_failed"); } } }`,
    );
    const r = make([soft]);
    await r.loadFirstParty();
    await r.prepare();
    expect(lines.find((l) => l.event === "provider_off")?.fields).toEqual({
      index: 0,
      provider: "demo",
      reason: "prepare_failed",
    });
    expect(offs).toEqual(["demo"]);
  });

  it("a required plugin that fails to load stops the boot", async () => {
    const broken = join(dir, "broken");
    mkdirSync(broken);
    writeFileSync(
      join(broken, "package.json"),
      JSON.stringify({
        name: "broken",
        type: "module",
        agentHub: { firstParty: true, required: true, id: "demo", resume: true },
      }),
    );
    writeFileSync(join(broken, "index.mjs"), `throw new Error("no");`);
    const r = make([join(broken, "index.mjs")]);
    await expect(r.loadFirstParty()).rejects.toBeInstanceOf(RuntimeBootError);
    // FB-94: the core ends here; the sessions it kept for the plugin stay as they were stored.
    expect(offs).toEqual([]);
  });

  it("does not switch an inline plugin off for flooding, and never restarts it", async () => {
    const noisy = pkg(
      "noisy",
      { firstParty: true },
      `{ manifest: manifest("demo"), ops: { start: () => ({}) },
         notes: { welcome: (a, ctx) => { for (let i = 0; i < 1500; i += 1) ctx.emit("load.sample", { cpuMs: 1 }); } } }`,
    );
    const r = make([noisy]);
    await r.loadFirstParty();
    await r.startInline();
    await until("samples", () => r.loadCpuMs("demo") >= 1500);
    expect(r.info()[0]?.state).toBe("on");
    expect(lines).toEqual([]);
  });

  it("an op error stays an op error", async () => {
    const file = pkg(
      "fp",
      { firstParty: true },
      DEF("demo", `"models.list": () => { throw new Err("not_found"); },`),
    );
    const r = make([file]);
    await r.loadFirstParty();
    await r.startInline();
    await expect(r.call("demo", "models.list", { projectRoot: ROOT })).rejects.toMatchObject({
      code: "not_found",
    });
    await sleep(20);
    expect(r.info()[0]?.state).toBe("on");
  });
});

describe("ProviderRuntime view memory with a real roster", () => {
  let dir: string;
  let runtime: ProviderRuntime | null = null;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ah-view-"));
  });
  afterEach(async () => {
    await runtime?.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  it("events a steer-only upsert, and drops the memory (and the steer) on ended", async () => {
    const base = join(dir, "fp");
    mkdirSync(base);
    writeFileSync(
      join(base, "package.json"),
      JSON.stringify({ name: "fp", type: "module", agentHub: { firstParty: true } }),
    );
    const file = join(base, "index.mjs");
    const steer = `{ message: true, interrupt: false, continue: false, stop: false, reason: null }`;
    writeFileSync(
      file,
      `${V2_PRELUDE}
export default define({
  manifest: manifest("demo"),
  ops: { start: () => ({}) },
  notes: {
    welcome: (a, ctx) => ctx.emit("session.upsert", { sessionId: "s1", cwd: ${JSON.stringify(ROOT)}, state: "idle" }),
    "projects.set": (a, ctx) => ctx.emit("session.upsert", { sessionId: "s1", steer: ${steer} }),
    "session.forget": (a, ctx) => ctx.emit("session.ended", { sessionId: "s1", state: "asleep" }),
  },
});`,
    );
    const roster = new Roster({
      roots: () => [{ projectId: "prj_A", rootPath: ROOT }],
      rosterWindowMs: 48 * 3_600_000,
      membership: new Membership({ realpath: (path) => path }),
    });
    const batches: Array<Array<{ kind: string; event?: string }>> = [];
    let now = Date.parse("2026-12-15T10:00:00.000Z");
    const stamp = () => {
      now += 10;
      return { wall: now, mono: now };
    };
    runtime = new ProviderRuntime({
      specifiers: [file],
      providerOptions: {},
      log: recordingLog([]),
      coreVersion: "1",
      hubPackagesDir: dir,
      projects: () => [],
      knowsSession: (id) => roster.entry(id) !== undefined,
      registerView: (id, view) => {
        roster.provider(id, view);
      },
      onSession: (change) => {
        const at = stamp();
        batches.push(
          change.kind === "upsert"
            ? roster.upsert(change.provider, change.sessionId, change.data, at, change.apply)
            : roster.ended(change.provider, change.sessionId, change.data, at, change.apply),
        );
      },
      onOff: () => {},
    });
    await runtime.loadFirstParty();
    await runtime.startInline();
    await until("added", () => batches.length >= 1);
    expect(batches[0]?.[0]).toMatchObject({ kind: "session", event: "added" });
    expect(roster.wireSession("demo:s1")?.steer.message).toBe(false);

    runtime.projectsChanged();
    await until("steer update", () => batches.length >= 2);
    expect(batches[1]?.[0]).toMatchObject({ kind: "session", event: "updated" });
    expect(roster.wireSession("demo:s1")?.steer.message).toBe(true);

    // `session.forget` is a core note; the plugin answers it with an ended event.
    const entries = (runtime as unknown as { entries: Array<{ end: { send(m: unknown): void } }> })
      .entries;
    entries[0]?.end.send({ t: "note", op: "session.forget", args: { sessionId: "s1" } });
    await until("ended", () => batches.length >= 3);
    expect(batches[2]?.[0]).toMatchObject({ kind: "session", event: "updated" });
    expect(roster.wireSession("demo:s1")).toMatchObject({ live: false, state: "asleep" });
    expect(roster.wireSession("demo:s1")?.steer.reason).toBe("watch_only");
  });
});

describe("inline delivery order", () => {
  it("commits a session.batch before a microtask the plugin queues right after emitting it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ah-order-"));
    let runtime: ProviderRuntime | null = null;
    try {
      const base = join(dir, "fp");
      mkdirSync(base);
      writeFileSync(
        join(base, "package.json"),
        JSON.stringify({ name: "fp", type: "module", agentHub: { firstParty: true } }),
      );
      const file = join(base, "index.mjs");
      writeFileSync(
        file,
        `${V2_PRELUDE}
export default define({
  manifest: manifest("demo"),
  ops: { start: () => ({}) },
  notes: {
    welcome: (a, ctx) => {
      ctx.emit("session.batch", { items: [{ upsert: { sessionId: "s1", cwd: ${JSON.stringify(ROOT)}, state: "idle" } }] });
      queueMicrotask(() => globalThis.__order.push("plugin"));
    },
  },
});`,
      );
      const order: string[] = [];
      (globalThis as unknown as { __order: string[] }).__order = order;
      const roster = new Roster({
        roots: () => [{ projectId: "prj_A", rootPath: ROOT }],
        rosterWindowMs: 48 * 3_600_000,
        membership: new Membership({ realpath: (path) => path }),
      });
      runtime = new ProviderRuntime({
        specifiers: [file],
        providerOptions: {},
        log: recordingLog([]),
        coreVersion: "1",
        hubPackagesDir: dir,
        projects: () => [],
        knowsSession: (id) => roster.entry(id) !== undefined,
        registerView: (id, view) => {
          roster.provider(id, view);
        },
        onSession: () => {
          order.push("core");
        },
        onOff: () => {},
      });
      await runtime.loadFirstParty();
      await runtime.startInline();
      await until("both", () => order.length >= 2);
      expect(order).toEqual(["core", "plugin"]);
    } finally {
      await runtime?.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("inline events at shutdown and on errors", () => {
  it("applies a session.batch between mute and stop, and survives an error while applying", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ah-mute-"));
    const lines: Line[] = [];
    const seen: string[] = [];
    let fail = false;
    const base = join(dir, "fp");
    mkdirSync(base);
    writeFileSync(
      join(base, "package.json"),
      JSON.stringify({ name: "fp", type: "module", agentHub: { firstParty: true } }),
    );
    const file = join(base, "index.mjs");
    writeFileSync(
      file,
      `${V2_PRELUDE}
export default define({
  manifest: manifest("demo"),
  ops: { start: () => ({}) },
  notes: { welcome: (a, ctx) => { globalThis.__emit = (ev, data) => ctx.emit(ev, data); } },
});`,
    );
    const runtime = new ProviderRuntime({
      specifiers: [file],
      providerOptions: {},
      log: recordingLog(lines),
      coreVersion: "1",
      hubPackagesDir: dir,
      projects: () => [],
      onSession: (change) => {
        if (fail) throw new Error("disk");
        seen.push(change.kind);
      },
      onOff: () => {},
    });
    try {
      await runtime.loadFirstParty();
      await runtime.startInline();
      const emit = (globalThis as unknown as { __emit: (ev: string, data: unknown) => void })
        .__emit;
      const upsert = { sessionId: "s1", cwd: ROOT, state: "idle" };
      const batch = { items: [{ upsert }] };
      fail = true;
      emit("session.batch", batch);
      await until("logged", () => lines.some((line) => line.event === "provider_event_failed"));
      fail = false;
      runtime.mute();
      emit("session.upsert", upsert);
      emit("session.batch", batch);
      await until("applied", () => seen.length > 0);
      await runtime.stop();
      emit("session.batch", batch);
      await new Promise((resolve) => setImmediate(resolve));
      expect(seen).toEqual(["batch"]);
    } finally {
      await runtime.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("inline storage at shutdown and sessions.resend (P4b-3)", () => {
  async function setup(options: {
    onSession: (change: SessionChange) => readonly string[] | undefined;
    writes?: string[];
  }) {
    const dir = mkdtempSync(join(tmpdir(), "ah-resend-"));
    const lines: Line[] = [];
    const base = join(dir, "fp");
    mkdirSync(base);
    writeFileSync(
      join(base, "package.json"),
      JSON.stringify({ name: "fp", type: "module", agentHub: { firstParty: true } }),
    );
    const file = join(base, "index.mjs");
    writeFileSync(
      file,
      `${V2_PRELUDE}
globalThis.__resends = [];
export default define({
  manifest: manifest("demo"),
  ops: { start: () => ({}) },
  notes: {
    welcome: (a, ctx) => { globalThis.__emit = (ev, data) => ctx.emit(ev, data); },
    "sessions.resend": (a) => { globalThis.__resends.push(a.sessionIds); },
  },
});`,
    );
    const writes = options.writes ?? [];
    const runtime = new ProviderRuntime({
      specifiers: [file],
      providerOptions: {},
      log: recordingLog(lines),
      coreVersion: "1",
      hubPackagesDir: dir,
      projects: () => [],
      storage: {
        load: () => new Map(),
        put: (_provider, key) => writes.push(`put:${key}`),
        delete: (_provider, key) => writes.push(`delete:${key}`),
      },
      onSession: options.onSession,
      onOff: () => {},
    });
    await runtime.loadFirstParty();
    await runtime.startInline();
    const g = globalThis as unknown as {
      __emit: (ev: string, data: unknown) => void;
      __resends: string[][];
    };
    return {
      runtime,
      emit: g.__emit,
      resends: g.__resends,
      lines,
      done: () => rmSync(dir, { recursive: true, force: true }),
    };
  }

  const upsert = (id: string) => ({ upsert: { sessionId: id, cwd: ROOT, state: "idle" } });
  const flush = () => new Promise((resolve) => setImmediate(resolve));

  it("applies a plugin's storage writes between mute and stop and flushes them", async () => {
    const writes: string[] = [];
    const t = await setup({ onSession: () => [], writes });
    try {
      t.emit("storage.put", { key: "host/a", value: { x: 1 } });
      await flush();
      t.runtime.flushAllStorage();
      t.runtime.mute();
      t.emit("storage.put", { key: "host/b", value: { x: 2 } });
      await flush();
      t.emit("storage.delete", { key: "host/a" });
      await flush();
      await t.runtime.stop();
      expect(writes).toEqual(["put:host/a", "put:host/b", "delete:host/a"]);
    } finally {
      await t.runtime.stop();
      t.done();
    }
  });

  it("asks once for a session whose item failed, and again after an apply of it succeeded", async () => {
    const failing = new Set<string>(["demo:s1"]);
    const t = await setup({
      onSession: (change) => (change.kind === "batch" ? [...failing] : undefined),
    });
    try {
      t.emit("session.batch", { items: [upsert("s1"), upsert("s2")] });
      await until("asked", () => t.resends.length === 1);
      expect(t.resends).toEqual([["s1"]]);
      // A second failure in a row is not asked for again.
      t.emit("session.batch", { items: [upsert("s1")] });
      await flush();
      expect(t.resends).toHaveLength(1);
      // An apply that succeeds clears the mark; the next failure is asked for again.
      failing.clear();
      t.emit("session.batch", { items: [upsert("s1")] });
      await flush();
      failing.add("demo:s1");
      t.emit("session.batch", { items: [upsert("s1")] });
      await until("asked again", () => t.resends.length === 2);
      expect(t.resends[1]).toEqual(["s1"]);
    } finally {
      await t.runtime.stop();
      t.done();
    }
  });

  it("asks for every session of a batch the core threw on, and never once muted", async () => {
    const fail = true;
    const t = await setup({
      onSession: () => {
        if (fail) throw new Error("disk");
        return [];
      },
    });
    try {
      t.emit("session.batch", { items: [upsert("s1"), upsert("s2")] });
      await until("asked", () => t.resends.length === 1);
      expect(t.resends[0]).toEqual(["s1", "s2"]);
      expect(t.lines.some((line) => line.event === "provider_event_failed")).toBe(true);
      t.runtime.mute();
      t.emit("session.batch", { items: [upsert("s3")] });
      await flush();
      expect(t.resends).toHaveLength(1);
      expect(fail).toBe(true);
    } finally {
      await t.runtime.stop();
      t.done();
    }
  });
});

describe("inline channel", () => {
  it("delivers asynchronously, one microtask later", async () => {
    const channel = inlineChannel({ strict: false });
    const seen: unknown[] = [];
    channel.core.onMessage((m) => seen.push(m));
    channel.plugin.send({ t: "event", ev: "notice", data: {} });
    expect(seen).toEqual([]);
    await Promise.resolve();
    expect(seen).toHaveLength(1);
  });

  it("round-trips through JSON and refuses what JSON would change", () => {
    expect(jsonRoundTrip({ a: [1, { b: null }], c: "x" })).toEqual({ a: [1, { b: null }], c: "x" });
    expect(() => jsonRoundTrip({ f: () => 1 })).toThrow(TypeError);
    expect(() => jsonRoundTrip({ d: new Date() })).toThrow(TypeError);
    expect(() => jsonRoundTrip({ m: new Map() })).toThrow(TypeError);
    expect(() => jsonRoundTrip({ n: 1n })).toThrow(TypeError);
    class Thing {
      x = 1;
    }
    expect(() => jsonRoundTrip({ t: new Thing() })).toThrow(TypeError);
  });

  it("copies messages when strict, so the plugin cannot share objects with the core", async () => {
    const channel = inlineChannel({ strict: true });
    const seen: Array<{ data: { n: number } }> = [];
    channel.core.onMessage((m) => seen.push(m as { data: { n: number } }));
    const data = { n: 1 };
    channel.plugin.send({ t: "event", ev: "load.sample", data });
    data.n = 2;
    await Promise.resolve();
    expect(seen[0]?.data.n).toBe(1);
  });
});
