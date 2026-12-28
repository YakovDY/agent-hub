import { describe, expect, it } from "vitest";
import { E2E_FILES, planFor } from "./select-map.ts";

describe("planFor", () => {
  it("selects nothing for web, docs and unit tests", () => {
    const plan = planFor([
      "packages/web/src/meadow/art/atlas.ts",
      "e2e/src/memory/run.ts",
      "docs/backlog.md",
      "packages/provider-claude/src/roster.test.ts",
    ]);
    expect(plan).toMatchObject({ gate: [], files: [], all: false });
  });

  it("FB-106: the client library and the example select the interface e2e only", () => {
    for (const path of ["packages/client/src/events.ts", "examples/interface-minimal/app.js"]) {
      expect(planFor([path])).toMatchObject({ gate: [], files: ["interface"], all: false });
    }
  });

  it("FB-49 P10: Claude's setup module (CLI code) selects no e2e", () => {
    const plan = planFor([
      "packages/provider-claude/src/setup.ts",
      "packages/provider-claude/src/setup/install.ts",
      "packages/provider-claude/src/setup/hook-form.ts",
    ]);
    expect(plan).toMatchObject({ gate: [], files: [], all: false });
  });

  it("FB-97: the folder browser selects no e2e", () => {
    const plan = planFor([
      "packages/core/src/domain/folders.ts",
      "packages/core/src/api/folders-route.ts",
    ]);
    expect(plan).toMatchObject({ gate: [], files: [], all: false });
  });

  it("maps hook ingress to hooks, held-hook, attention and gate E01/E03", () => {
    const plan = planFor(["packages/provider-claude/src/hook-ingress/ingress.ts"]);
    expect(plan.gate).toEqual(["E01", "E03"]);
    expect(plan.files).toEqual(
      expect.arrayContaining(["hooks", "held-hook", "attention", "question"]),
    );
  });

  it("maps the session host to launch, continue, conversation and gate E02", () => {
    const plan = planFor(["packages/session-host/src/host.ts"]);
    expect(plan.gate).toEqual(["E02"]);
    expect(plan.files).toEqual(expect.arrayContaining(["launch", "continue", "conversation"]));
  });

  it("maps the roster reducer to roster and gate E01/E04", () => {
    const plan = planFor(["packages/provider-claude/src/roster.ts"]);
    expect(plan.gate).toEqual(["E01", "E04"]);
    expect(plan.files).toContain("roster");
  });

  it("maps remote access and auth to remote, push and gate E06", () => {
    const plan = planFor(["packages/core/src/api/auth/pairing.ts"]);
    expect(plan.gate).toEqual(["E06"]);
    expect(plan.files).toEqual(["push", "remote", "signed-out"]);
  });

  it("FB-95: the account and folder-trust code selects the signed-out e2e only", () => {
    const plan = planFor([
      "packages/provider-claude/src/account.ts",
      "packages/provider-claude/src/folder-trust.ts",
      "packages/core/src/providers/launch.ts",
    ]);
    expect(plan).toMatchObject({ gate: [], files: ["signed-out"], all: false });
  });

  it("maps the upload store, routes and attachment reader to uploads", () => {
    for (const path of [
      "packages/core/src/domain/uploads.ts",
      "packages/core/src/domain/attachments.ts",
      "packages/core/src/api/upload-routes.ts",
      "packages/core/src/store/uploads.ts",
      "packages/provider-claude/src/transcript/attachments.ts",
    ]) {
      const plan = planFor([path]);
      expect(plan.all).toBe(false);
      expect(plan.files).toContain("uploads");
      expect(plan.gate).toEqual(["E02"]);
    }
    expect(planFor(["e2e/src/uploads.e2e.test.ts"])).toMatchObject({
      gate: [],
      files: ["uploads"],
    });
  });

  it("maps the provider runtime, the v2 contract and the reference plugin to providers", () => {
    for (const path of [
      "packages/core/src/providers/runtime/markers.ts",
      "packages/core/src/providers/gateway.ts",
      "packages/core/src/providers/plugin-worker.ts",
      "packages/core/src/providers/usage.ts",
      "packages/core/src/api/usage-routes.ts",
      "packages/provider-claude/src/usage/service.ts",
      "packages/contract/src/provider/v2.ts",
      "examples/provider-reference/plugin.ts",
      "e2e/src/providers.e2e.test.ts",
    ]) {
      expect(planFor([path])).toMatchObject({
        gate: [],
        files: ["providers", "providers-mixed", "signed-out"],
        all: false,
      });
    }
    // The runtime itself loads Claude and feeds the snapshot: everything.
    expect(planFor(["packages/core/src/providers/runtime/runtime.ts"]).all).toBe(true);
    expect(planFor(["packages/core/src/domain/attention/store.ts"])).toMatchObject({
      gate: ["E03"],
      files: expect.arrayContaining(["providers", "attention"]),
    });
  });

  it("selects providers for the watchdog, the plugin event consumer, the turn ledger and the gateway", () => {
    expect(planFor(["packages/core/src/domain/watchdog/plugin-subagents.ts"])).toMatchObject({
      gate: ["E04"],
      files: ["providers", "providers-mixed", "subagents", "watchdog"],
      all: false,
    });
    expect(planFor(["packages/core/src/domain/watchdog/watchdog.ts"]).files).toEqual(
      expect.arrayContaining(["watchdog", "subagents", "providers"]),
    );
    for (const path of [
      "packages/core/src/domain/plugin-turns.ts",
      "packages/core/src/providers/plugin-events.ts",
      "packages/core/src/api/steer-control.ts",
    ]) {
      const plan = planFor([path]);
      // What each selected before the rule: the whole set.
      expect(plan.files).toEqual([...E2E_FILES]);
      expect(plan.gate).toEqual(["E01", "E02", "E03", "E04", "E06"]);
      expect(plan.files).toContain("providers");
    }
  });

  it("selects providers-mixed for what selects providers and for Claude's session, history and attention code", () => {
    for (const path of [
      "examples/provider-reference/plugin.ts",
      "packages/core/src/providers/gateway.ts",
      "e2e/src/providers.e2e.test.ts",
      "packages/provider-claude/src/attention/responder.ts",
      "packages/provider-claude/src/transcript/reader.ts",
      "packages/provider-claude/src/sessions.ts",
      "packages/core/src/domain/history.ts",
    ]) {
      expect(planFor([path]).files, path).toContain("providers-mixed");
    }
    expect(planFor(["e2e/src/providers-mixed.e2e.test.ts"])).toMatchObject({
      gate: [],
      files: ["providers-mixed"],
    });
  });

  it("selects nothing for the tutorial plugin and for READMEs, the reference plugin's too", () => {
    for (const path of [
      "examples/README.md",
      "examples/provider-tutorial/plugin.ts",
      "examples/provider-tutorial/harness.ts",
      "examples/provider-tutorial/package.json",
      "examples/provider-reference/README.md",
      "packages/core/README.md",
    ]) {
      expect(planFor([path]), path).toMatchObject({ gate: [], files: [], all: false });
    }
  });

  it("maps a changed e2e file to itself", () => {
    expect(planFor(["e2e/src/hooks.e2e.test.ts"])).toMatchObject({ gate: [], files: ["hooks"] });
    expect(planFor(["e2e/src/run-e04.ts"])).toMatchObject({ gate: ["E04"], files: [] });
  });

  it("falls back to everything for an unmapped or shared path", () => {
    const plan = planFor(["packages/core/src/store/db.ts"]);
    expect(plan.all).toBe(true);
    expect(plan.files).toEqual([...E2E_FILES]);
    expect(plan.gate).toEqual(["E01", "E02", "E03", "E04", "E06"]);
  });

  it("maps the machines and the link to the machines and providers suites", () => {
    const plan = planFor([
      "packages/provider-remote-core/src/link.ts",
      "packages/core/src/domain/machines-store.ts",
      "packages/core/src/api/machines-routes.ts",
    ]);
    expect(plan.all).toBe(false);
    expect(plan.files).toEqual([
      "machines",
      "machines-control",
      "machines-files",
      "machines-gateway",
      "machines-open",
      "providers",
    ]);
    expect(plan.gate).toEqual([]);
  });
});
