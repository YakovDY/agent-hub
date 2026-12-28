/** FB-94: how `session.upsert.applied` of any plugin and the hub's records make model and effort. */
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSandbox, type Sandbox } from "../../test/support/sandbox.ts";
import { SessionSettings } from "../domain/session-settings.ts";
import { type Db, openStore } from "../store/db.ts";
import { firstPartyBridge } from "./first-party.ts";

describe("firstPartyBridge settings", () => {
  let sandbox: Sandbox;
  let db: Db;
  let bridge: ReturnType<typeof firstPartyBridge>;
  beforeEach(async () => {
    sandbox = createSandbox("first-party");
    db = await openStore({ path: join(sandbox.root, "hub.db"), backupDir: sandbox.root });
    bridge = firstPartyBridge({} as never, new SessionSettings({ db }));
  });
  afterEach(() => {
    db.close();
    sandbox.remove();
  });

  it("a plugin that reports nothing keeps its own model and effort", () => {
    expect(bridge.settings("ref", "ref:s", "m1", "low")).toBeUndefined();
  });

  it("the applied model wins with the plugin's name for it, until it is withdrawn", () => {
    const model = { value: "m2", displayName: "Model Two" };
    bridge.applied("ref", "ref:s", { model, effort: "high" });
    expect(bridge.settings("ref", "ref:s", "m1", "low")).toMatchObject({ model, effort: "high" });
    bridge.applied("ref", "ref:s", null);
    expect(bridge.settings("ref", "ref:s", "m1", "low")).toBeUndefined();
  });

  it("an applied effort alone does not replace the plugin's name of the model it read", () => {
    bridge.applied("ref", "ref:s", { model: null, effort: "high" });
    const wire = bridge.settings("ref", "ref:s", "m1", "low");
    expect(wire).toMatchObject({ effort: "high" });
    expect(wire).not.toHaveProperty("model");
  });

  it("a plugin that is off takes its own reports with it, and no other's", () => {
    const model = { value: "m", displayName: "M" };
    bridge.applied("ref", "ref:s", { model, effort: null });
    bridge.applied("oth", "oth:s", { model, effort: null });
    bridge.providerOff("ref");
    expect(bridge.settings("ref", "ref:s", null, null)).toBeUndefined();
    expect(bridge.settings("oth", "oth:s", null, null)).toMatchObject({ model });
  });
});
