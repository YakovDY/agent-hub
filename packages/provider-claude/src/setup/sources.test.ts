import { describe, expect, it } from "vitest";
import { claudeInputs } from "./inputs.ts";
import { claudeManifestOf } from "./sources.ts";

describe("Claude's part of the flat install manifest", () => {
  const base = {
    version: "0.1.0",
    installedAt: "2026-12-01T10:00:00.000Z",
    preSha256: null,
    postSha256: "a",
    backupPath: null,
    settingsWasAbsent: true,
    events: ["Stop"],
    plistPath: "/p",
    label: "l",
  };

  it("reads manifests from before story 6 with nothing added", () => {
    expect(claudeManifestOf(base)).toMatchObject({
      mcpServerAdded: false,
      allowRuleAdded: false,
      claudeBin: null,
    });
    expect(
      claudeManifestOf({ ...base, mcpServerAdded: true, allowRuleAdded: true, claudeBin: "/c" }),
    ).toMatchObject({ mcpServerAdded: true, allowRuleAdded: true, claudeBin: "/c" });
  });

  it("is null when no record or a key the restore needs is missing or odd", () => {
    expect(claudeManifestOf(null)).toBeNull();
    expect(claudeManifestOf({ ...base, postSha256: 3 })).toBeNull();
    expect(claudeManifestOf({ ...base, events: "Stop" })).toBeNull();
  });
});

describe("Claude's setup inputs", () => {
  it("registers this checkout's built share server by default; tests override it", () => {
    const ctx = { repoRoot: "/r", packagesDir: "/r/packages", inputs: {} } as Parameters<
      typeof claudeInputs
    >[0];
    expect(claudeInputs(ctx).mcpShareMain).toBe("/r/packages/mcp-share/dist/main.js");
    expect(
      claudeInputs({ ...ctx, inputs: { mcpShareMain: "/x.js", eventsPath: 3 } }),
    ).toMatchObject({
      mcpShareMain: "/x.js",
      eventsPath: "/r/packages/hook-shim/events.json",
    });
  });
});
