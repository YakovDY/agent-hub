import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  checkFile,
  fileForPlatform,
  parseManifest,
  verifyManifestSignature,
} from "../../../packages/platform/src/release-manifest.ts";
import { buildRelease } from "../build.mjs";
import { makeKeys } from "../lib/keys.mjs";
import { readZip } from "../lib/zip.mjs";
import { fakeDeps, fakeNode, fakeRepo, tmp } from "./support/fake-repo.mjs";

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

async function build(extra = {}) {
  const { repo } = fakeRepo();
  track(repo);
  const out = track(tmp("rel-out-"));
  const deps = track(fakeDeps().deps);
  const result = await buildRelease({
    repo,
    out,
    depsDir: deps,
    skipBuild: true,
    platforms: ["darwin-arm64", "win32-x64"],
    nodeProvider: async (p) => fakeNode(p),
    fingerprint: async () => "f".repeat(64),
    signKey: (await import("../lib/keys.mjs")).loadSigningKey(home),
    ...extra,
  });
  return { repo, out, ...result };
}

describe("buildRelease", () => {
  it("writes archives, a valid manifest and a signature that verifies", async () => {
    const { out, manifest } = await build();
    const bytes = readFileSync(join(out, "manifest.json"));
    const parsed = parseManifest(bytes);
    expect(parsed.version).toBe("1.2.3");
    expect(parsed.createdAt).toBe("2026-12-01T10:00:00.000Z");
    expect(parsed.files.map((f) => f.name)).toEqual([
      "agent-hub-1.2.3-darwin-arm64.tar.gz",
      "agent-hub-1.2.3-win32-x64.zip",
    ]);
    const sig = readFileSync(join(out, "manifest.sig"), "utf8");
    expect(verifyManifestSignature(bytes, sig, publics)).toBe(true);
    // The second key is only a spare: the signature is the first key's, and it needs only one match.
    expect(verifyManifestSignature(bytes, sig, [publics[1]])).toBe(false);
    const changed = Buffer.from(bytes);
    changed[changed.length - 5] ^= 1;
    expect(verifyManifestSignature(changed, sig, publics)).toBe(false);
    for (const file of manifest.files) {
      expect(await checkFile(join(out, file.name), file)).toBeNull();
    }
    expect(fileForPlatform(parsed, "win32-x64")?.size).toBeGreaterThan(0);
  });

  it("makes the same archives twice (reproducible)", async () => {
    const a = await build();
    const b = await build();
    expect(b.manifest.files).toEqual(a.manifest.files);
    expect(b.manifest.commit).toBe(a.manifest.commit);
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
    expect([...zip.keys()].every((n) => n.startsWith("1.2.3/"))).toBe(true);
  });

  it("refuses a dirty tree unless allowed, and a missing key", async () => {
    const { repo } = fakeRepo();
    track(repo);
    writeFileSync(join(repo, "stray.txt"), "x");
    const deps = track(fakeDeps().deps);
    const base = {
      repo,
      out: track(tmp()),
      depsDir: deps,
      skipBuild: true,
      platforms: ["darwin-arm64"],
      nodeProvider: async (p) => fakeNode(p),
      fingerprint: async () => "f".repeat(64),
    };
    await expect(buildRelease({ ...base, noSign: true })).rejects.toThrow(/not clean/);
    await expect(buildRelease({ ...base, allowDirty: true, signKey: null })).rejects.toThrow(
      /no signing key|release:keys/,
    );
    const ok = await buildRelease({ ...base, allowDirty: true, noSign: true });
    expect(ok.manifest.version).toBe("1.2.3");
    mkdirSync(join(ok.out), { recursive: true });
  });

  it("refuses production dependencies with an install script", async () => {
    const { repo } = fakeRepo();
    track(repo);
    const { deps } = fakeDeps({
      "bad/package.json": JSON.stringify({
        name: "bad",
        version: "1.0.0",
        scripts: { postinstall: "x" },
      }),
    });
    track(deps);
    await expect(
      buildRelease({
        repo,
        out: track(tmp()),
        depsDir: deps,
        skipBuild: true,
        platforms: ["darwin-arm64"],
        nodeProvider: async (p) => fakeNode(p),
        noSign: true,
      }),
    ).rejects.toThrow(/install script/);
  });
});
