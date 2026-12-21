/**
 * FB-64 D4: `core --check-store <file>` as a real process on copies of a small store: a good one
 * migrates and reports its schema, one from a newer core is refused, a missing file is not
 * created. Nothing else appears beside the file (no lock, no backup, no WAL leftovers).
 */
import { execFile } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openStore } from "../src/store/db.ts";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const run = promisify(execFile);

async function check(file: string) {
  try {
    const { stdout } = await run(
      process.execPath,
      ["--conditions=development", MAIN, "--check-store", file],
      {
        env: { PATH: process.env.PATH ?? "", AGENT_HUB_HOME: join(file, "..", "nohome") },
      },
    );
    return { code: 0, out: JSON.parse(stdout) as unknown };
  } catch (error) {
    const e = error as { code: number; stdout: string };
    return { code: e.code, out: JSON.parse(e.stdout) as unknown };
  }
}

describe("core --check-store", () => {
  let dir: string;
  let good: string;
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "check-store-test-"));
    good = join(dir, "hub.db");
    const db = await openStore({ path: good, backupDir: dir });
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    db.close();
    for (const name of readdirSync(dir))
      if (name !== "hub.db") rmSync(join(dir, name), { force: true });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("applies the migrations to a copy that is behind and prints its schema", async () => {
    const copy = join(dir, "copy.db");
    copyFileSync(good, copy);
    const db = new Database(copy);
    const current = (db.prepare("PRAGMA user_version").get() as { user_version: number })
      .user_version;
    db.close();
    const result = await check(copy);
    expect(result).toEqual({ code: 0, out: { schema: current } });
    expect(readdirSync(dir).sort()).toEqual(["copy.db", "hub.db"]);
  });

  it("refuses a store newer than this core", async () => {
    const copy = join(dir, "newer.db");
    copyFileSync(good, copy);
    const db = new Database(copy);
    db.exec("PRAGMA user_version = 9999");
    db.close();
    expect(await check(copy)).toEqual({ code: 1, out: { code: "store_too_new" } });
    expect(readdirSync(dir).sort()).toEqual(["hub.db", "newer.db"]);
  });

  it("does not create a file that is not there", async () => {
    const missing = join(dir, "missing.db");
    expect(await check(missing)).toEqual({ code: 1, out: { code: "not_found" } });
    expect(existsSync(missing)).toBe(false);
  });
});
