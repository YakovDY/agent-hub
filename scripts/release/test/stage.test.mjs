import { chmodSync, existsSync, lstatSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { sdkPin } from "../lib/sdk.mjs";
import { copyTree, productionProblems, stageVersion } from "../lib/stage.mjs";
import { walk } from "../lib/util.mjs";
import {
  fakeDeps,
  fakeKit,
  fakeLock,
  fakeNode,
  fakeRepo,
  link,
  put,
  SDK_INTEGRITY,
  SDK_VERSION,
  tmp,
} from "./support/fake-repo.mjs";

const made = [];
const track = (d) => {
  made.push(d);
  return d;
};
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

function stage(platform = "linux-x64", deps = fakeDeps().deps, extra = {}) {
  const { repo } = fakeRepo();
  const root = track(tmp("rel-stage-"));
  track(repo);
  track(deps);
  const out = stageVersion({
    repo,
    depsDir: deps,
    root,
    version: "1.2.3",
    platform,
    commit: "abc",
    node: fakeNode(platform),
    mtimeMs: Date.UTC(2026, 11, 1),
    settings: "s".repeat(64),
    kitDir: fakeKit(track(tmp("rel-kit-")), "1.2.3"),
    ...extra,
  });
  return out;
}

describe("stageVersion", () => {
  const out = stage();
  const rel = walk(out).map((i) => i.rel);

  it("lays out the design: bundle.json, node, real package folders", () => {
    expect(JSON.parse(readFileSync(join(out, "bundle.json"), "utf8"))).toEqual({
      schema: 1,
      version: "1.2.3",
      platform: "linux-x64",
      commit: "abc",
      node: "26.0.0",
      settings: "s".repeat(64),
      npm: [
        {
          name: "@anthropic-ai/claude-agent-sdk",
          version: SDK_VERSION,
          integrity: SDK_INTEGRITY,
        },
      ],
    });
    expect(rel).toContain("node/bin/node");
    expect(rel).toContain("node/LICENSE");
    expect(rel).toContain("node_modules/left-pad/index.js");
    expect(rel).toContain("node_modules/@agent-hub/core/migrations");
    expect(rel).toContain("node_modules/@agent-hub/core/fixtures");
    expect(rel).toContain("node_modules/@agent-hub/cli/bin");
    expect(rel).toContain("node_modules/@agent-hub/provider-claude/src/supported-versions.json");
    expect(rel).toContain("node_modules/@agent-hub/hook-shim/agent-hub-hook");
    expect(rel).toContain("node_modules/@agent-hub/web/dist/main.js");
    expect(rel).not.toContain("node_modules/@agent-hub/web/src");
  });
  it("has no links, maps, build info, dotfiles of npm or type files but the start kit's", () => {
    expect(walk(out).filter((i) => i.stat.isSymbolicLink())).toEqual([]);
    expect(rel.filter((r) => /\.(map|d\.ts|tsbuildinfo)$/.test(r))).toEqual([
      "interface-kit/client/types/client/index.d.ts",
    ]);
    expect(rel).not.toContain("node_modules/.package-lock.json");
  });
  it("sets the executable bits and writes the licences", () => {
    expect(lstatSync(join(out, "node/bin/node")).mode & 0o111).toBeTruthy();
    expect(
      lstatSync(join(out, "node_modules/@agent-hub/hook-shim/agent-hub-hook")).mode & 0o111,
    ).toBeTruthy();
    expect(lstatSync(join(out, "node_modules/left-pad/index.js")).mode & 0o111).toBe(0);
    const text = readFileSync(join(out, "THIRD-PARTY-LICENSES.txt"), "utf8");
    expect(text).toContain("left-pad 1.0.0");
    expect(text).toContain("License: MIT");
    expect(text).toContain("MIT text");
    expect(text).toContain("@s/pkg 2.0.0");
    expect(text).toContain("Node licence");
    expect(text).not.toContain("@agent-hub/");
    expect(readFileSync(join(out, "LICENSE"), "utf8")).toBe("the hub's licence");
  });
  it("leaves the Agent SDK out, keeps its peers and says where it comes from", () => {
    expect(rel.filter((r) => r.includes("claude-agent-sdk"))).toEqual([]);
    expect(rel).toContain("node_modules/@anthropic-ai/sdk/package.json");
    const text = readFileSync(join(out, "THIRD-PARTY-LICENSES.txt"), "utf8");
    expect(text).toContain("@anthropic-ai/sdk 3.0.0");
    const [before, after] = text.split("Not in this archive");
    expect(before).not.toContain("claude-agent-sdk");
    expect(after).toContain(`@anthropic-ai/claude-agent-sdk ${SDK_VERSION}`);
    expect(after).toContain("All rights reserved");
  });
  it("puts node.exe under node/ on Windows", () => {
    const win = walk(stage("win32-x64")).map((i) => i.rel);
    expect(win).toContain("node/node.exe");
    expect(win).toContain("node/LICENSE");
  });
  it("fails when a packaged file is missing", () => {
    const { repo } = fakeRepo();
    track(repo);
    rmSync(join(repo, "packages/core/migrations"), { recursive: true });
    expect(() =>
      stageVersion({
        repo,
        depsDir: track(fakeDeps().deps),
        root: track(tmp()),
        version: "1",
        platform: "linux-x64",
        commit: "a",
        node: fakeNode(),
        mtimeMs: 0,
      }),
    ).toThrow(/migrations is missing/);
  });
});

describe("the start kit in a bundle", () => {
  const kit = () => fakeKit(track(tmp("rel-kit-")), "1.2.3");

  it("is copied whole to interface-kit/", () => {
    const out = stage();
    expect(readFileSync(join(out, "interface-kit/site/hub-client.js"), "utf8")).toBe(
      "site/hub-client.js",
    );
    expect(existsSync(join(out, "interface-kit/client/package.json"))).toBe(true);
  });
  it("must be there, whole, of the release's version and without other type files", () => {
    const failing = (kitDir) => () => stage("linux-x64", fakeDeps().deps, { kitDir });
    expect(failing(undefined)).toThrow(/no start kit/);
    const partial = kit();
    rmSync(join(partial, "site/hub-client.js"));
    expect(failing(partial)).toThrow(/no site\/hub-client\.js/);
    expect(failing(fakeKit(track(tmp()), "1.2.2"))).toThrow(/kit is of 1\.2\.2/);
    const stray = kit();
    put(join(stray, "site/x.d.ts"), "export {}");
    expect(failing(stray)).toThrow(/unwanted files.*site\/x\.d\.ts/);
  });
});

describe("the invented agents of `interface try` in a bundle", () => {
  it("are the two files, outside node_modules, and must be there", () => {
    const out = stage();
    const demo = walk(out)
      .map((i) => i.rel)
      .filter((rel) => rel.startsWith("interface-try"));
    expect(demo.sort()).toEqual([
      "interface-try-invented-agents",
      "interface-try-invented-agents/fake-agent.ts",
      "interface-try-invented-agents/plugin.ts",
    ]);
    const { repo } = fakeRepo();
    track(repo);
    rmSync(join(repo, "examples/provider-reference/fake-agent.ts"));
    expect(() => stage("linux-x64", fakeDeps().deps, { repo })).toThrow(
      /fake-agent\.ts is missing/,
    );
  });
});

describe("what a bundle cannot carry", () => {
  it("refuses the SDK's platform package and a second copy of the SDK", () => {
    for (const path of [
      "@anthropic-ai/claude-agent-sdk-linux-x64/claude",
      "pkg/node_modules/@anthropic-ai/claude-agent-sdk/package.json",
    ]) {
      const { deps } = fakeDeps({ [path]: "{}" });
      expect(() => stage("linux-x64", deps)).toThrow(/must not be in a bundle/);
    }
  });
  it("refuses a lockfile and package.json files that name different versions", () => {
    const { repo } = fakeRepo();
    track(repo);
    put(join(repo, "package-lock.json"), fakeLock("0.3.334"));
    expect(() => sdkPin(repo)).toThrow(/names .* 0\.3\.333, package-lock\.json has 0\.3\.334/);
    put(join(repo, "package-lock.json"), JSON.stringify({ packages: {} }));
    expect(() => sdkPin(repo)).toThrow(/no version and SHA-512/);
  });
  it("refuses a link", () => {
    const dir = track(tmp());
    put(join(dir, "real"), "x");
    link(join(dir, "real"), join(dir, "alias"));
    expect(() => copyTree(join(dir, "alias"), join(dir, "to"))).toThrow(/link/);
  });
  it("names native files and install scripts", () => {
    const { deps, m } = fakeDeps({
      "native/package.json": JSON.stringify({
        name: "native",
        version: "1.0.0",
        scripts: { install: "node-gyp rebuild" },
      }),
      "native/build/addon.node": "ELF",
    });
    track(deps);
    const problems = productionProblems(m);
    expect(problems).toContain("native@1.0.0 has an install script");
    expect(problems.some((p) => p.includes("addon.node"))).toBe(true);
    expect(productionProblems(fakeDeps().m)).toEqual([]);
  });
  it("leaves out test folders of dependencies and refuses non-ASCII names", () => {
    const { deps } = fakeDeps({
      "pkg/package.json": JSON.stringify({ name: "pkg", version: "1.0.0" }),
      "pkg/index.js": "1",
      "pkg/test/fixtures/snow \u2603/index.html": "<p>",
      "pkg/lib/__tests__/a.js": "1",
      "pkg/lib/tests/b.js": "1",
      "pkg/lib/real.js": "1",
    });
    track(deps);
    const out = stage("linux-x64", deps);
    const names = walk(out).map((i) => i.rel);
    expect(names).toContain("node_modules/pkg/lib/real.js");
    expect(names.filter((n) => /\/(test|tests|__tests__)(\/|$)/.test(n))).toEqual([]);
    const { deps: odd } = fakeDeps({
      "pkg2/package.json": JSON.stringify({ name: "pkg2", version: "1.0.0" }),
      "pkg2/\u2603.js": "1",
    });
    track(odd);
    expect(() => stage("linux-x64", odd)).toThrow(/not plain ASCII.*pkg2/);
  });
  it("ignores a chmod of the source tree's own mode bits", () => {
    const dir = track(tmp());
    put(join(dir, "a"), "x", 0o600);
    chmodSync(join(dir, "a"), 0o700);
    copyTree(join(dir, "a"), join(dir, "b"));
    expect(existsSync(join(dir, "b"))).toBe(true);
    expect(lstatSync(join(dir, "b")).mode & 0o777).toBe(0o755);
  });
});
