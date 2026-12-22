import { chmodSync, existsSync, lstatSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { copyTree, productionProblems, stageVersion } from "../lib/stage.mjs";
import { walk } from "../lib/util.mjs";
import { fakeDeps, fakeNode, fakeRepo, link, put, tmp } from "./support/fake-repo.mjs";

const made = [];
const track = (d) => {
  made.push(d);
  return d;
};
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

function stage(platform = "linux-x64", deps = fakeDeps().deps) {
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
  it("has no links, maps, type files, build info or dotfiles of npm", () => {
    expect(walk(out).filter((i) => i.stat.isSymbolicLink())).toEqual([]);
    expect(rel.filter((r) => /\.(map|d\.ts|tsbuildinfo)$/.test(r))).toEqual([]);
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

describe("what a bundle cannot carry", () => {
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
