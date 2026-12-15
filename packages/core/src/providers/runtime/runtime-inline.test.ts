/**
 * FB-49 P2: first-party plugins on the inline transport: loaded on the core's thread, the boot
 * phases (hello, prepare, reconcile, start, stop), unprefixed ids, the `required` lock rule,
 * flood exemption, and the JSON round trip that keeps inline honest.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
    notes: { welcome: (a, ctx) => {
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
    expect(trace).toEqual(["welcome", "prepare", "reconcile:start", "start"]);
    expect(r.info()[0]).toMatchObject({ id: "demo", state: "on" });
    expect(changes[0]).toMatchObject({ sessionId: "demo:s1", kind: "upsert" });
    await r.stop();
    expect(trace.at(-1)).toBe("stop:2000");
    expect(lines).toEqual([]);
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
        agentHub: { firstParty: true, required: true },
      }),
    );
    writeFileSync(join(broken, "index.mjs"), `throw new Error("no");`);
    const r = make([join(broken, "index.mjs")]);
    await expect(r.loadFirstParty()).rejects.toBeInstanceOf(RuntimeBootError);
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
