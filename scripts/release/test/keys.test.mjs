import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { verifyManifestSignature } from "../../../packages/platform/src/release-manifest.ts";
import { loadSigningKey, makeKeys, signBytes } from "../lib/keys.mjs";
import { tmp } from "./support/fake-repo.mjs";

const dirs = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe("release keys", () => {
  const base = tmp();
  dirs.push(base);
  const home = join(base, "keys");
  const keysFile = join(base, "release-keys.ts");
  writeFileSync(
    keysFile,
    "// release-keys:begin\nexport const RELEASE_PUBLIC_KEYS: readonly string[] = [];\n// release-keys:end\n",
  );
  const publics = makeKeys({ home, keysFile });

  it("makes two pairs with private files 0600 in a 0700 folder, public halves in the source", () => {
    expect(publics).toHaveLength(2);
    expect(statSync(home).mode & 0o777).toBe(
      process.platform === "win32" ? statSync(home).mode & 0o777 : 0o700,
    );
    if (process.platform !== "win32") {
      expect(statSync(join(home, "key1.pem")).mode & 0o777).toBe(0o600);
      expect(statSync(join(home, "key2.pem")).mode & 0o777).toBe(0o600);
    }
    const source = readFileSync(keysFile, "utf8");
    for (const key of publics) expect(source).toContain(`"${key}"`);
    expect(source).toContain("release-keys:end");
  });
  it("never overwrites", () => {
    const before = readFileSync(join(home, "key1.pem"), "utf8");
    expect(() => makeKeys({ home, keysFile })).toThrow(/never overwritten/);
    expect(readFileSync(join(home, "key1.pem"), "utf8")).toBe(before);
  });
  it("signs with the first key", () => {
    const bytes = Buffer.from("manifest");
    const sig = signBytes(bytes, loadSigningKey(home));
    expect(verifyManifestSignature(bytes, sig, [publics[0]])).toBe(true);
    expect(verifyManifestSignature(bytes, sig, [publics[1]])).toBe(false);
  });
  it("checks the source file before it makes any key", () => {
    const fresh = join(base, "fresh");
    const bad = join(base, "no-markers.ts");
    writeFileSync(bad, "export const X = 1;\n");
    expect(() => makeKeys({ home: fresh, keysFile: bad })).toThrow(/markers/);
    expect(existsSync(fresh)).toBe(false);
  });
  it("finds no key in an empty home", () => {
    const empty = tmp();
    dirs.push(empty);
    expect(loadSigningKey(empty)).toBeNull();
  });
});
