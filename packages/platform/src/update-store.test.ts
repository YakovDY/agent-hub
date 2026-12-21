import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it } from "vitest";
import { editUpdateFile, readUpdateFile, updateFilePath } from "./update-file.ts";
import { copyStore, readStoreSchema, restoreStore } from "./update-store.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ahs-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("copies a store with its WAL, reads the schema, and restores it over a newer one", async () => {
  const live = join(dir, "hub.db");
  const db = new DatabaseSync(live);
  db.exec(
    "PRAGMA journal_mode = WAL; CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('a'); PRAGMA user_version = 3",
  );
  expect(await copyStore(live, join(dir, "backup", "copy.db"))).toBe(3);
  db.exec("INSERT INTO t VALUES ('b'); PRAGMA user_version = 4");
  db.close();
  expect(readStoreSchema(live)).toBe(4);
  restoreStore(join(dir, "backup", "copy.db"), live);
  expect(existsSync(`${live}-wal`)).toBe(false);
  expect(readStoreSchema(live)).toBe(3);
  const again = new DatabaseSync(live);
  expect(again.prepare("SELECT v FROM t").all()).toEqual([{ v: "a" }]);
  again.close();
  expect(readStoreSchema(join(dir, "no.db"))).toBeNull();
});

it("writes update.json atomically with mode 0600 and reads an empty record when it is broken", () => {
  expect(readUpdateFile(dir).run).toBeNull();
  editUpdateFile(dir, (file) => ({ ...file, checkedAt: "2026-12-21T10:00:00.000Z" }));
  expect(readUpdateFile(dir).checkedAt).toBe("2026-12-21T10:00:00.000Z");
  if (process.platform !== "win32") expect(statSync(updateFilePath(dir)).mode & 0o777).toBe(0o600);
  writeFileSync(updateFilePath(dir), "{not json");
  expect(readUpdateFile(dir).checkedAt).toBeNull();
});
