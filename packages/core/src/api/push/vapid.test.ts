import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ensureVapid, parseVapid } from "./vapid.ts";

describe("ensureVapid", () => {
  let dir: string;
  let path: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ah-vapid-"));
    path = join(dir, "vapid.json");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("creates a valid 0600 pair when the file is missing and keeps it afterwards", () => {
    const made = ensureVapid(path);
    expect(made.created).toBe(true);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(parseVapid(readFileSync(path, "utf8"))).toEqual(made.keys);
    expect(Buffer.from(made.keys.publicKey, "base64url")).toHaveLength(65);
    const again = ensureVapid(path);
    expect(again.created).toBe(false);
    expect(again.keys).toEqual(made.keys);
  });

  it("replaces a malformed file with a new pair", () => {
    for (const text of ["", "{", "[]", '{"publicKey":"x","privateKey":"y"}', '{"publicKey":1}']) {
      writeFileSync(path, text);
      const made = ensureVapid(path);
      expect(made.created, text).toBe(true);
      expect(parseVapid(readFileSync(path, "utf8"))).toEqual(made.keys);
    }
  });

  it("tightens a loose mode on a valid file", () => {
    const made = ensureVapid(path);
    writeFileSync(path, `${JSON.stringify(made.keys)}\n`, { mode: 0o644 });
    expect(ensureVapid(path).created).toBe(false);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });
});
