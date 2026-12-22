import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import {
  checkFile,
  fileForPlatform,
  openManifest,
  parseManifest,
  verifyManifestSignature,
} from "../../../packages/platform/src/release-manifest.ts";
import { buildRelease } from "../build.mjs";
import { loadSigningKey, makeKeys } from "../lib/keys.mjs";
import { readZip } from "../lib/zip.mjs";
import { fakeDeps, fakeKit, fakeNode, fakeRepo, put, tmp } from "./support/fake-repo.mjs";

const platformRoot = fileURLToPath(new URL("../../..", import.meta.url));
const made = [];
const track = (d) => {
  made.push(d);
  return d;
};
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

const keysFile = join(track(tmp()), "release-keys.ts");
writeFileSync(
  keysFile,
  "// release-keys:begin\nexport const RELEASE_PUBLIC_KEYS: readonly string[] = [];\n// release-keys:end\n",
);
const home = join(track(tmp()), "keys");
const publics = makeKeys({ home, keysFile });
const signKey = loadSigningKey(home);

async function build(extra = {}) {
  const { repo, git } = fakeRepo();
  track(repo);
  const out = track(tmp("rel-out-"));
  const result = await buildRelease({
    repo,
    out,
    platformRoot,
    prepare: async () => {},
    kit: (_src, version, to) => fakeKit(to, version),
    depsDir: track(fakeDeps().deps),
    platforms: ["darwin-arm64", "win32-x64"],
    nodeProvider: async (p, o) => fakeNode(p, o),
    fingerprint: async () => "f".repeat(64),
    signKey,
    publicKeys: publics,
    ...extra,
  });
  return { repo, git, out, ...result };
}

describe("signed build from a clean worktree of the commit", () => {
  it("writes archives, a valid manifest and a signature that opens with the keys", async () => {
    const { out, manifest, commit } = await build();
    const bytes = readFileSync(join(out, "manifest.json"));
    const sig = readFileSync(join(out, "manifest.sig"), "utf8");
    const parsed = openManifest(bytes, sig, publics);
    expect(parsed.commit).toBe(commit);
    expect(parsed.unsigned).toBeUndefined();
    expect(parsed.createdAt).toBe("2026-12-01T10:00:00.000Z");
    expect(parsed.files.map((f) => f.name)).toEqual([
      "agent-hub-1.2.3-darwin-arm64.tar.gz",
      "agent-hub-1.2.3-win32-x64.zip",
    ]);
    expect(verifyManifestSignature(bytes, sig, [publics[1]])).toBe(false);
    const changed = Buffer.from(bytes);
    changed[changed.length - 5] ^= 1;
    expect(verifyManifestSignature(changed, sig, publics)).toBe(false);
    for (const file of manifest.files)
      expect(await checkFile(join(out, file.name), file)).toBeNull();
    expect(fileForPlatform(parsed, "win32-x64")?.size).toBeGreaterThan(0);
  });

  it("builds the commit, not what is in the live tree, and removes its worktree", async () => {
    const { repo, git } = fakeRepo();
    track(repo);
    put(join(repo, "packages/core/dist/main.js"), "// STALE LIVE EDIT");
    const out = track(tmp("rel-out-"));
    const run = () =>
      buildRelease({
        repo,
        out,
        platformRoot,
        prepare: async () => {},
        kit: (_src, version, to) => fakeKit(to, version),
        depsDir: track(fakeDeps().deps),
        platforms: ["darwin-arm64"],
        nodeProvider: async (p, o) => fakeNode(p, o),
        fingerprint: async () => "f".repeat(64),
        signKey,
        publicKeys: publics,
      });
    const { manifest } = await run();
    const list = spawnSync(
      "tar",
      [
        "-xzOf",
        join(out, manifest.files[0].name),
        "1.2.3/node_modules/@agent-hub/core/dist/main.js",
      ],
      { encoding: "utf8" },
    );
    expect(list.stdout).toBe("// core");
    expect(git("worktree", "list").stdout.trim().split("\n")).toHaveLength(1);
  });

  it("makes the same archives twice (reproducible), whatever the umask", async () => {
    const before = process.umask(0o022);
    try {
      const a = await build();
      process.umask(0o077);
      const b = await build();
      expect(b.manifest.files).toEqual(a.manifest.files);
    } finally {
      process.umask(before);
    }
  });

  it("holds one top folder with the right contents in both archive kinds", async () => {
    const { out, manifest } = await build();
    const tar = join(out, manifest.files[0].name);
    const list = spawnSync("tar", ["-tzvf", tar], { encoding: "utf8" }).stdout.split("\n");
    expect(list.find((l) => l.endsWith("1.2.3/node/bin/node"))).toMatch(/^-rwx/);
    const names = spawnSync("tar", ["-tzf", tar], { encoding: "utf8" })
      .stdout.split("\n")
      .filter(Boolean);
    expect(names.every((n) => n.startsWith("1.2.3/"))).toBe(true);
    expect(names).toContain("1.2.3/bundle.json");
    const zip = readZip(readFileSync(join(out, manifest.files[1].name)));
    expect(zip.get("1.2.3/node/node.exe")).toBeTruthy();
  });

  it("writes each file entry on one line, the form the installers read", async () => {
    const { out } = await build();
    const lines = readFileSync(join(out, "manifest.json"), "utf8").split("\n");
    const entries = lines.filter((l) => l.includes('"platform"'));
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatch(
      /^ {4}\{"platform":"darwin-arm64","name":"[^"]+","size":\d+,"sha256":"[0-9a-f]{64}"\},?$/,
    );
  });

  it("removes an old manifest first", async () => {
    const out = track(tmp("rel-out-"));
    writeFileSync(join(out, "manifest.json"), "old");
    writeFileSync(join(out, "manifest.sig"), "old");
    const { repo } = fakeRepo("not a version");
    track(repo);
    await expect(
      buildRelease({
        repo,
        out,
        platformRoot,
        prepare: async () => {},
        kit: (_src, version, to) => fakeKit(to, version),
        depsDir: track(fakeDeps().deps),
        platforms: ["darwin-arm64"],
        nodeProvider: async (p, o) => fakeNode(p, o),
        signKey,
        publicKeys: publics,
      }),
    ).rejects.toThrow(/not a semver/);
    // refused before touching the folder; a failure after it leaves none
    const other = await build({
      out,
      nodeProvider: async () => {
        throw new Error("no node");
      },
    }).catch((e) => e);
    expect(other.message).toBe("no node");
    expect(existsSync(join(out, "manifest.json"))).toBe(false);
    expect(existsSync(join(out, "manifest.sig"))).toBe(false);
  });
});

describe("signing guards", () => {
  it("refuses a signer whose public half the commit does not list, and fewer than two keys", async () => {
    await expect(build({ publicKeys: [publics[1], "x".repeat(44)] })).rejects.toThrow(
      /not in release-keys/,
    );
    await expect(build({ publicKeys: [publics[0]] })).rejects.toThrow(/fewer than two/);
  });
  it("refuses without a key unless unsigned", async () => {
    await expect(build({ signKey: null, noSign: false })).rejects.toThrow(/no signing key/);
  });
});

describe("unsigned builds", () => {
  it("--no-sign, --allow-dirty and --skip-build write no signature and say so", async () => {
    for (const extra of [{ noSign: true }, { allowDirty: true, skipBuild: true }]) {
      const { out } = await build(extra);
      expect(existsSync(join(out, "manifest.sig"))).toBe(false);
      const m = parseManifest(readFileSync(join(out, "manifest.json")));
      expect(m.unsigned).toBe(true);
    }
  });
  it("refuses production dependencies with an install script", async () => {
    const { deps } = fakeDeps({
      "bad/package.json": JSON.stringify({
        name: "bad",
        version: "1.0.0",
        scripts: { postinstall: "x" },
      }),
    });
    track(deps);
    await expect(build({ depsDir: deps, noSign: true })).rejects.toThrow(/install script/);
  });
});
