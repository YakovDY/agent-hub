/** `connectedSetups` (FB-49 P10): which setup modules the config's `providers` lead to. */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installPaths } from "../src/install/context.ts";
import { connectedSetups, effectiveProviders } from "../src/install/providers.ts";
import { createTempHome, type TempHome, testContext } from "./install-support.ts";

describe("connected provider setups", () => {
  let t: TempHome;
  beforeEach(() => {
    t = createTempHome();
  });
  afterEach(() => t.cleanup());

  function paths() {
    return installPaths(testContext(t, 0));
  }
  function config(value: Record<string, unknown>): void {
    mkdirSync(t.stateDir, { recursive: true });
    writeFileSync(join(t.stateDir, "config.json"), JSON.stringify(value));
  }

  it("the effective list is Claude first for a legacy config, as written for version 2", () => {
    expect(effectiveProviders({})).toEqual(["@agent-hub/provider-claude"]);
    expect(effectiveProviders({ providers: ["x-plugin"] })).toEqual([
      "@agent-hub/provider-claude",
      "x-plugin",
    ]);
    expect(effectiveProviders({ configVersion: 2, providers: ["x-plugin", 3] })).toEqual([
      "x-plugin",
    ]);
  });

  it("loads Claude's setup for a missing config", async () => {
    const found = await connectedSetups(paths());
    expect(found.failures).toEqual([]);
    expect(found.setups.map((s) => [s.specifier, s.setup.id])).toEqual([
      ["@agent-hub/provider-claude", "claude"],
    ]);
  });

  it("skips a package that exports no ./setup, without a failure", async () => {
    // `@agent-hub/contract` is a real package with no `./setup` subpath.
    config({ configVersion: 2, providers: ["@agent-hub/contract"] });
    expect(await connectedSetups(paths())).toMatchObject({ setups: [], failures: [] });
  });

  it("names a setup module that fails to load or is not a setup", async () => {
    config({ configVersion: 2, providers: ["boom-plugin", "odd-plugin", "ok-plugin"] });
    const load = async (specifier: string): Promise<unknown> => {
      if (specifier === "boom-plugin") throw new Error("syntax error in the module");
      if (specifier === "odd-plugin") return { default: { id: "odd" } };
      return { default: fakeSetup("ok") };
    };
    const found = await connectedSetups(paths(), load);
    expect(found.setups.map((s) => s.specifier)).toEqual(["ok-plugin"]);
    expect(found.failures).toEqual([
      { specifier: "boom-plugin", message: "boom-plugin/setup cannot be loaded (error)" },
      { specifier: "odd-plugin", message: "odd-plugin/setup does not export a setup module" },
    ]);
  });

  it("looks up no setup for a path entry", async () => {
    const seen: string[] = [];
    config({ configVersion: 2, providers: ["/abs/plugin.js", "./rel/plugin.js", "ok-plugin"] });
    await connectedSetups(paths(), async (specifier) => {
      seen.push(specifier);
      return { default: fakeSetup("ok") };
    });
    expect(seen).toEqual(["ok-plugin"]);
  });

  it("an unreadable config falls back to the default (preflight reports the file)", async () => {
    mkdirSync(t.stateDir, { recursive: true });
    writeFileSync(join(t.stateDir, "config.json"), "{not json");
    const found = await connectedSetups(paths(), async () => ({ default: fakeSetup("claude") }));
    expect(found.setups).toHaveLength(1);
  });
});

function fakeSetup(id: string) {
  const unused = async () => {
    throw new Error("not called");
  };
  return {
    id,
    preflight: unused,
    plan: unused,
    install: unused,
    uninstallPlan: unused,
    uninstall: unused,
    diagnose: unused,
  };
}
