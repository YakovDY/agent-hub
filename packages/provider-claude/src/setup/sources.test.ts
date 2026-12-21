import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { claudeInputs } from "./inputs.ts";
import {
  BaselineError,
  claudeManifestOf,
  findFixtureDir,
  readRecordedCanUseTool,
  readSupportedVersions,
} from "./sources.ts";

const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "ah-sources-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("supported-versions.json", () => {
  const range = { minimum: "2.1.333", testedUpTo: "2.1.353", knownBad: [] };
  const write = (value: unknown) => {
    const path = join(temp(), "supported-versions.json");
    writeFileSync(path, JSON.stringify(value));
    return path;
  };

  it("reads the range form", () => {
    expect(
      readSupportedVersions(write({ claude: range, swttch: range, sdk: range })).claude,
    ).toEqual(range);
  });

  it("rejects the old list form and a missing or odd range", () => {
    expect(() => readSupportedVersions(write({ claude: ["2.1.333"], swttch: [] }))).toThrow(
      BaselineError,
    );
    expect(() => readSupportedVersions(write({ claude: range, swttch: range }))).toThrow(
      "sdk must hold minimum, testedUpTo and knownBad",
    );
    expect(() =>
      readSupportedVersions(
        write({ claude: { ...range, minimum: "x" }, swttch: range, sdk: range }),
      ),
    ).toThrow("claude must hold");
  });
});

describe("recorded fixtures by version", () => {
  const make = (...versions: string[]) => {
    const root = temp();
    for (const v of versions) {
      mkdirSync(join(root, `claude-${v}`), { recursive: true });
      writeFileSync(
        join(root, `claude-${v}`, "can-use-tool.json"),
        JSON.stringify({ requests: [{ tool_name: "x" }] }),
      );
    }
    return root;
  };

  it("uses the installed version's own recording first", () => {
    const root = make("2.1.340", "2.1.350");
    expect(findFixtureDir(root, "2.1.350", "can-use-tool.json")).toEqual({
      dir: join(root, "claude-2.1.350"),
    });
  });

  it("falls back to the newest recording that is not newer, and says which", () => {
    const root = make("2.1.333", "2.1.340", "2.1.360");
    expect(findFixtureDir(root, "2.1.353", "can-use-tool.json")).toEqual({
      dir: join(root, "claude-2.1.340"),
      fallback: "2.1.340",
    });
    expect(readRecordedCanUseTool(root, "2.1.353")).toMatchObject({
      ok: true,
      fixtureVersion: "2.1.340",
    });
  });

  it("finds none below the oldest recording or for an unknown version", () => {
    const root = make("2.1.340");
    expect(findFixtureDir(root, "2.1.339", "can-use-tool.json")).toBeNull();
    expect(findFixtureDir(root, null, "can-use-tool.json")).toBeNull();
    expect(findFixtureDir(root, "2.1.x", "can-use-tool.json")).toBeNull();
  });
});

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
