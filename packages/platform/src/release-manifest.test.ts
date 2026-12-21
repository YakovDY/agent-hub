import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  checkFile,
  compareVersions,
  fileForPlatform,
  isNewerVersion,
  openManifest,
  parseManifest,
  parseVersion,
  verifyManifestSignature,
} from "./release-manifest.ts";

const HASH = "a".repeat(64);
const good = () => ({
  schema: 1,
  version: "1.2.3",
  commit: "0123456789abcdef0123456789abcdef01234567",
  createdAt: "2026-12-21T10:00:00.000Z",
  settings: HASH,
  files: [
    {
      platform: "darwin-arm64",
      name: "agent-hub-1.2.3-darwin-arm64.tar.gz",
      size: 10,
      sha256: HASH,
    },
    { platform: "win32-x64", name: "agent-hub-1.2.3-win32-x64.zip", size: 12, sha256: HASH },
  ],
});
type M = ReturnType<typeof good> & { files: Array<Record<string, unknown>> };
const parse = (m: unknown) => parseManifest(JSON.stringify(m));

function keyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64");
  return { raw, privateKey };
}

describe("versions", () => {
  it("orders by semver, ignores build data, ranks a prerelease lower", () => {
    expect(compareVersions("1.2.3", "1.2.4")).toBe(-1);
    expect(compareVersions("1.10.0", "1.9.9")).toBe(1);
    expect(compareVersions("1.2.3+abc", "1.2.3+xyz")).toBe(0);
    expect(compareVersions("1.2.3-rc.1", "1.2.3")).toBe(-1);
    expect(compareVersions("1.2.3-rc.2", "1.2.3-rc.10")).toBe(-1);
    expect(compareVersions("1.2.3-alpha", "1.2.3-1")).toBe(1);
    expect(compareVersions("1.2.3-rc", "1.2.3-rc.1")).toBe(-1);
    expect(isNewerVersion("0.2.0", "0.1.9")).toBe(true);
    expect(isNewerVersion("0.1.9", "0.1.9")).toBe(false);
  });
  it("is strict: no leading zeros, big prerelease numbers compare exactly", () => {
    expect(parseVersion("01.2.3")).toBeNull();
    expect(parseVersion("1.2.3-01")).toBeNull();
    expect(parseVersion("1.2.3-")).toBeNull();
    expect(parseVersion("1.2.3-a..b")).toBeNull();
    expect(compareVersions("1.0.0-99999999999999999999", "1.0.0-99999999999999999998")).toBe(1);
  });
  it("refuses what is not semver", () => {
    expect(parseVersion("1.2")).toBeNull();
    expect(parseVersion("v1.2.3")).toBeNull();
    expect(() => compareVersions("x", "1.0.0")).toThrow();
  });
});

describe("parseManifest", () => {
  it("accepts a good manifest and picks a platform's file", () => {
    const m = parse(good());
    expect(fileForPlatform(m, "win32-x64")?.name).toMatch(/\.zip$/);
    expect(fileForPlatform(m, "linux-x64")).toBeNull();
  });
  it.each([
    [
      "schema",
      (m: M) => {
        m.schema = 2;
      },
    ],
    [
      "version",
      (m: M) => {
        m.version = "1.2";
      },
    ],
    [
      "commit",
      (m: M) => {
        m.commit = "zz";
      },
    ],
    [
      "settings",
      (m: M) => {
        m.settings = "abc";
      },
    ],
    [
      "empty files",
      (m: M) => {
        m.files = [];
      },
    ],
    [
      "path in name",
      (m: M) => {
        m.files[0].name = "../x.tar.gz";
      },
    ],
    [
      "backslash in name",
      (m: M) => {
        m.files[0].name = "a\\x.zip";
      },
    ],
    [
      "size",
      (m: M) => {
        m.files[0].size = 0;
      },
    ],
    [
      "platform",
      (m: M) => {
        m.files[0].platform = "darwin-ppc";
      },
    ],
    [
      "sha",
      (m: M) => {
        m.files[0].sha256 = "ABC";
      },
    ],
    [
      "twice a platform",
      (m: M) => {
        m.files[1].platform = "darwin-arm64";
      },
    ],
  ])("refuses a bad %s", (_name, damage) => {
    const m = good() as M;
    damage(m);
    expect(() => parse(m)).toThrow(/manifest/);
  });
  it("refuses text that is not an object", () => {
    expect(() => parseManifest("nope")).toThrow();
    expect(() => parseManifest("[]")).toThrow();
  });
});

describe("signature", () => {
  const bytes = Buffer.from(JSON.stringify(good()));
  const first = keyPair();
  const second = keyPair();
  const sig = sign(null, bytes, first.privateKey).toString("base64");

  it("accepts the signature of any listed key", () => {
    expect(verifyManifestSignature(bytes, sig, [first.raw])).toBe(true);
    expect(verifyManifestSignature(bytes, sig, [second.raw, first.raw])).toBe(true);
    const viaSecond = sign(null, bytes, second.privateKey).toString("base64");
    expect(verifyManifestSignature(bytes, viaSecond, [first.raw, second.raw])).toBe(true);
  });
  it("refuses a changed byte, a wrong key, no keys and a damaged signature", () => {
    const changed = Buffer.from(bytes);
    changed[5] = (changed[5] as number) ^ 1;
    expect(verifyManifestSignature(changed, sig, [first.raw])).toBe(false);
    expect(verifyManifestSignature(bytes, sig, [second.raw])).toBe(false);
    expect(verifyManifestSignature(bytes, sig, [])).toBe(false);
    expect(verifyManifestSignature(bytes, "AAAA", [first.raw])).toBe(false);
    expect(verifyManifestSignature(bytes, sig, ["not a key"])).toBe(false);
  });
});

describe("checkFile", () => {
  const dir = mkdtempSync(join(tmpdir(), "rm-test-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "f");
  writeFileSync(file, "hello");
  // sha256("hello")
  const sha = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";
  it("matches size and hash, names the difference otherwise", async () => {
    expect(await checkFile(file, { size: 5, sha256: sha })).toBeNull();
    expect(await checkFile(file, { size: 6, sha256: sha })).toMatch(/size 5/);
    expect(await checkFile(file, { size: 5, sha256: HASH })).toMatch(/SHA-256/);
    expect(await checkFile(join(dir, "none"), { size: 5, sha256: sha })).toMatch(/ENOENT/);
  });
});

describe("openManifest", () => {
  const first = keyPair();
  const bytes = Buffer.from(JSON.stringify(good()));
  const sig = sign(null, bytes, first.privateKey).toString("base64");
  it("verifies first, then parses", () => {
    expect(openManifest(bytes, sig, [first.raw]).version).toBe("1.2.3");
    expect(() => openManifest(bytes, sig, [keyPair().raw])).toThrow(/signature/);
    const bad = Buffer.from("not json");
    const badSig = sign(null, bad, first.privateKey).toString("base64");
    expect(() => openManifest(bad, badSig, [first.raw])).toThrow(/not JSON/);
  });
  it("refuses a signed manifest that says it is unsigned", () => {
    const u = Buffer.from(JSON.stringify({ ...good(), unsigned: true }));
    const s = sign(null, u, first.privateKey).toString("base64");
    expect(() => openManifest(u, s, [first.raw])).toThrow(/unsigned/);
  });
});
