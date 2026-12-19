/**
 * FB-15 scenarios on the FB-49 runtime: real worker threads on `.mjs` v1 plugins in a temp dir:
 * a good plugin, one that throws, loops, never finishes `start`, throws late, takes a taken id,
 * and reports garbage. Ported from the FB-15 plugin host's tests with the same assertions; the
 * reports now arrive as `session.upsert` / `session.ended` through the v1 adapter.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProviderRuntime, type SessionChange } from "./runtime.ts";
import { type Line, recordingLog, until } from "./test-support.ts";

describe("ProviderRuntime with v1 plugins", { timeout: 20_000 }, () => {
  let dir: string;
  let lines: Line[];
  let changes: SessionChange[];
  let offs: string[];
  let runtime: ProviderRuntime | null;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ah-plug-"));
    lines = [];
    changes = [];
    offs = [];
    runtime = null;
  });
  afterEach(async () => {
    await runtime?.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  function plugin(name: string, body: string): string {
    const path = join(dir, `${name}.mjs`);
    writeFileSync(path, body);
    return path;
  }
  const module = (id: string, start: string) =>
    `export default { id: ${JSON.stringify(id)}, name: "Test ${id}", start(ctx) { ${start} } };`;

  function run(paths: string[], startMs = 1500): ProviderRuntime {
    runtime = new ProviderRuntime({
      specifiers: paths,
      providerOptions: {},
      log: recordingLog(lines),
      coreVersion: "0.0.0",
      startMs,
      projects: () => [],
      onSession: (change) => changes.push(change),
      onOff: (provider) => offs.push(provider),
    });
    runtime.startWorkers();
    return runtime;
  }
  const off = (reason: string) =>
    lines.filter((l) => l.event === "provider_off" && l.fields.reason === reason);

  it("a good plugin reports and stays on", async () => {
    run([
      plugin(
        "good",
        module(
          "demo",
          `ctx.report({ type: "session", sessionId: "s1", cwd: "/x", state: "working" });`,
        ),
      ),
    ]);
    await until("report", () => changes.length > 0);
    expect(changes[0]).toMatchObject({
      provider: "demo",
      kind: "upsert",
      sessionId: "demo:s1",
      data: {
        cwd: "/x",
        state: "working",
        title: null,
        pid: null,
        live: true,
        endReason: null,
        activity: { kind: "thinking", tool: null },
      },
    });
    await until("on", () => runtime?.info()[0]?.state === "on");
    expect(runtime?.info()).toMatchObject([
      { id: "demo", name: "Test demo", capabilities: { sessions: true }, state: "on" },
    ]);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(lines).toEqual([]);
    expect(offs).toEqual([]);
  });

  it("switches off a plugin that throws, loops, never finishes start or throws late", async () => {
    run([
      plugin("throws", module("thrower", `throw new Error("secret detail");`)),
      plugin("loops", module("looper", `for (;;) {}`)),
      plugin("never", module("never", `return new Promise(() => {});`)),
      plugin(
        "late",
        module(
          "late",
          `ctx.report({ type: "session", sessionId: "s", cwd: "/x", state: "idle" }); setTimeout(() => { throw new Error("late"); }, 100);`,
        ),
      ),
      plugin("good", module("demo", `setInterval(() => {}, 1000);`)),
    ]);
    await until("all off", () => lines.filter((l) => l.event === "provider_off").length >= 4);
    const logged = lines.filter((l) => l.event === "provider_off");
    expect(logged.map((l) => l.fields.index).sort()).toEqual([0, 1, 2, 3]);
    expect(logged.find((l) => l.fields.index === 0)?.fields).toMatchObject({
      provider: "thrower",
      reason: "error",
    });
    expect(logged.find((l) => l.fields.index === 1)?.fields.reason).toBe("start_timeout");
    expect(logged.find((l) => l.fields.index === 2)?.fields.reason).toBe("start_timeout");
    expect(logged.find((l) => l.fields.index === 3)?.fields).toMatchObject({
      provider: "late",
      reason: "error",
    });
    expect(JSON.stringify(lines)).not.toContain("secret detail");
    expect([...offs].sort()).toEqual(["late", "looper", "never", "thrower"]);
    expect(offs).not.toContain("demo");
  });

  it("terminates a second plugin with a taken id, and one named claude", async () => {
    run([
      plugin("a", module("same", `setInterval(() => {}, 1000);`)),
      plugin(
        "b",
        module(
          "same",
          `ctx.report({ type: "session", sessionId: "x", cwd: "/x", state: "idle" });`,
        ),
      ),
      plugin("c", module("claude", `setInterval(() => {}, 1000);`)),
    ]);
    await until("two off", () => off("id_taken").length >= 2);
    expect(offs).not.toContain("same");
    expect(offs).not.toContain("claude");
    expect(changes).toEqual([]);
  });

  it("config order wins a duplicate id even when the later plugin says hello first", async () => {
    run([
      plugin(
        "slow",
        `await new Promise((r) => setTimeout(r, 300));\n${module("same", `ctx.report({ type: "session", sessionId: "a", cwd: "/x", state: "idle" });`)}`,
      ),
      plugin(
        "fast",
        module(
          "same",
          `ctx.report({ type: "session", sessionId: "b", cwd: "/x", state: "idle" });`,
        ),
      ),
    ]);
    await until("loser off", () => off("id_taken").length >= 1);
    await until("winner report", () => changes.length > 0);
    expect(off("id_taken")[0]?.fields.index).toBe(1);
    expect(changes.map((c) => c.sessionId)).toEqual(["same:a"]);
    expect(offs).toEqual([]);
  });

  it("switches off a plugin that floods with reports", async () => {
    run([
      plugin(
        "flood",
        module(
          "demo",
          `for (let i = 0; i < 1500; i += 1) ctx.report({ type: "session", sessionId: "s", cwd: "/x", state: "idle" }); setInterval(() => {}, 1000);`,
        ),
      ),
    ]);
    await until("flood off", () => off("flood").length >= 1);
    expect(offs).toEqual(["demo"]);
    expect(changes.length).toBeLessThanOrEqual(1000);
  });

  it("drops a malformed report and logs it once per plugin", async () => {
    run([
      plugin(
        "bad",
        module(
          "demo",
          `ctx.report({ type: "nope" }); ctx.report({ type: "session", sessionId: "a/b", cwd: "/x", state: "idle" }); ctx.report({ type: "session", sessionId: "ok", cwd: "/x", state: "idle" });`,
        ),
      ),
    ]);
    await until("valid report", () => changes.length > 0);
    expect(changes).toHaveLength(1);
    expect(lines.filter((l) => l.event === "provider_report_invalid")).toEqual([
      { level: "warn", event: "provider_report_invalid", fields: { provider: "demo" } },
    ]);
  });

  it("a v1 plugin that exits is off for good, with no restart", async () => {
    run([
      plugin(
        "exit",
        module(
          "demo",
          `ctx.report({ type: "session", sessionId: "s", cwd: "/x", state: "idle" }); setTimeout(() => process.exit(3), 50);`,
        ),
      ),
    ]);
    await until("off", () => off("exit").length >= 1);
    await new Promise((resolve) => setTimeout(resolve, 1300));
    expect(lines.filter((l) => l.event === "provider_off")).toHaveLength(1);
    expect(lines.some((l) => l.event === "provider_restarting")).toBe(false);
    expect(offs).toEqual(["demo"]);
    expect(runtime?.info()[0]?.state).toBe("off");
  });

  it("stop ends the workers without further reports or off lines", async () => {
    const p = run([
      plugin(
        "good",
        module(
          "demo",
          `setInterval(() => ctx.report({ type: "session", sessionId: "s", cwd: "/x", state: "idle" }), 20);`,
        ),
      ),
    ]);
    await until("report", () => changes.length > 0);
    await p.stop();
    const count = changes.length;
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(changes.length).toBe(count);
    expect(lines).toEqual([]);
    expect(offs).toEqual([]);
  });

  it("a v1 plugin is not sent the reconcile op on wake (FB-49 P13)", async () => {
    const r = run([plugin("good", module("demo", `setInterval(() => {}, 1000);`))]);
    await until("on", () => r.info()[0]?.state === "on");
    await expect(r.reconcile("wake", 50)).resolves.toBe("skipped");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(lines).toEqual([]);
    expect(r.info()[0]?.state).toBe("on");
  });
});
