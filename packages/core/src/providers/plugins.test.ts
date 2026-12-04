/**
 * FB-15: the plugin host with real worker threads on `.mjs` plugins in a temp dir: a good
 * plugin, one that throws, loops, never finishes `start`, throws late, takes a taken id, and
 * reports garbage.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ParsedReport } from "@agent-hub/contract/provider";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Logger } from "../log.ts";
import { ProviderPlugins } from "./plugins.ts";

interface Line {
  level: string;
  event: string;
  fields: Record<string, unknown>;
}

describe("ProviderPlugins", { timeout: 20_000 }, () => {
  let dir: string;
  let lines: Line[];
  let reports: Array<[string, ParsedReport]>;
  let offs: string[];
  let plugins: ProviderPlugins | null;

  const log: Logger = {
    debug() {},
    info() {},
    warn: (event, fields) => lines.push({ level: "warn", event, fields: fields ?? {} }),
    error: (event, fields) => lines.push({ level: "error", event, fields: fields ?? {} }),
    stderrOnly() {},
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ah-plug-"));
    lines = [];
    reports = [];
    offs = [];
    plugins = null;
  });
  afterEach(async () => {
    await plugins?.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  function plugin(name: string, body: string): string {
    const path = join(dir, `${name}.mjs`);
    writeFileSync(path, body);
    return path;
  }
  const module = (id: string, start: string) =>
    `export default { id: ${JSON.stringify(id)}, name: "Test ${id}", start(ctx) { ${start} } };`;

  function run(paths: string[], startMs = 1500): ProviderPlugins {
    plugins = new ProviderPlugins({
      paths,
      log,
      startMs,
      onReport: (provider, report) => reports.push([provider, report]),
      onOff: (provider) => offs.push(provider),
    });
    plugins.start();
    return plugins;
  }
  async function until(what: string, ok: () => boolean, ms = 8000): Promise<void> {
    const deadline = Date.now() + ms;
    while (!ok()) {
      if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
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
    await until("report", () => reports.length > 0);
    expect(reports[0]?.[0]).toBe("demo");
    expect(reports[0]?.[1]).toMatchObject({
      type: "session",
      sessionId: "s1",
      state: "working",
      title: null,
    });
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
    expect(reports).toEqual([]);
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
    await until("winner report", () => reports.length > 0);
    expect(off("id_taken")[0]?.fields.index).toBe(1);
    expect(reports.map(([, r]) => r.sessionId)).toEqual(["a"]);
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
    expect(reports.length).toBeLessThanOrEqual(1000);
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
    await until("valid report", () => reports.length > 0);
    expect(reports).toHaveLength(1);
    expect(lines.filter((l) => l.event === "provider_report_invalid")).toEqual([
      { level: "warn", event: "provider_report_invalid", fields: { provider: "demo" } },
    ]);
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
    await until("report", () => reports.length > 0);
    await p.stop();
    const count = reports.length;
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(reports.length).toBe(count);
    expect(lines).toEqual([]);
    expect(offs).toEqual([]);
  });
});
