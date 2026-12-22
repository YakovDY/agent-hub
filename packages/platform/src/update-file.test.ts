/** The update record as others see it while it is written and read (Windows, 2026-12-22). */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { WinAcl } from "./acl.ts";
import { createFileGuard } from "./fs.ts";
import {
  EMPTY_UPDATE_FILE,
  editUpdateFile,
  readUpdateFile,
  type UpdateFile,
  updateFilePath,
  writeUpdateFile,
} from "./update-file.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ah-uf-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const record = (checkedAt: string): UpdateFile => ({
  ...EMPTY_UPDATE_FILE,
  backups: [{ version: "0.2.7", path: "/b/hub.db", schema: 27, at: checkedAt }],
  checkedAt,
});
const failure = (code: string) => Object.assign(new Error(code), { code });

describe("the update record", () => {
  it("stays whole for a reader while a Windows write sets its access list", () => {
    writeUpdateFile(dir, record("one"));
    const seen: (string | null)[] = [];
    const guard = createFileGuard({
      platform: "win32",
      // Setting the list is the slow part: whoever reads now must see the old record.
      acl: {
        apply: () => {
          seen.push(readUpdateFile(dir).checkedAt);
          return { ok: true };
        },
      } as unknown as WinAcl,
    });
    writeUpdateFile(dir, record("two"), guard);
    expect(seen.length).toBeGreaterThan(0);
    expect(new Set(seen)).toEqual(new Set(["one"]));
    expect(readUpdateFile(dir)).toEqual(record("two"));
  });

  it("is read again when it cannot be opened for a moment, so an edit keeps what was there", () => {
    writeUpdateFile(dir, record("one"));
    let tries = 0;
    const read = (path: string) => {
      tries += 1;
      if (tries < 3) throw failure("EPERM");
      return readFileSync(path, "utf8");
    };
    expect(readUpdateFile(dir, read)).toEqual(record("one"));
    expect(tries).toBe(3);
    expect(editUpdateFile(dir, (file) => ({ ...file, checkedAt: "two" })).backups).toHaveLength(1);
  });

  it("is empty at once when absent, and when its content is broken", () => {
    let tries = 0;
    const absent = () => {
      tries += 1;
      throw failure("ENOENT");
    };
    expect(readUpdateFile(dir, absent)).toEqual(EMPTY_UPDATE_FILE);
    expect(tries).toBe(1);
    writeFileSync(updateFilePath(dir), "{");
    expect(readUpdateFile(dir)).toEqual(EMPTY_UPDATE_FILE);
  });
});
