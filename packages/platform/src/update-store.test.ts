import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it } from "vitest";
import { editUpdateFile, readUpdateFile, updateFilePath } from "./update-file.ts";
import {
  copyStore,
  readStoreSchema,
  removeStoreFiles,
  restoreStore,
  UpdateStoreError,
} from "./update-store.ts";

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

it("restores through a temp name, leaves no -wal, -shm or temp file, and says `restore` on failure", async () => {
  const live = join(dir, "hub.db");
  const db = new DatabaseSync(live);
  db.exec("PRAGMA journal_mode = WAL; CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('a')");
  const copy = join(dir, "copy.db");
  await copyStore(live, copy);
  db.exec("INSERT INTO t VALUES ('b')");
  // The newer store is open (WAL and shm exist): the restore goes over it.
  expect(existsSync(`${live}-wal`)).toBe(true);
  restoreStore(copy, live);
  db.close();
  const names = () => readdirSync(dir).filter((name) => !name.startsWith("copy.db"));
  expect(names()).toEqual(["hub.db"]);
  const again = new DatabaseSync(live);
  expect(again.prepare("SELECT v FROM t").all()).toEqual([{ v: "a" }]);
  again.close();
  try {
    restoreStore(join(dir, "missing.db"), live);
    expect.unreachable();
  } catch (error) {
    expect(error).toMatchObject({ name: "UpdateStoreError", code: "restore" });
  }
  expect(names()).toEqual(["hub.db"]);
});

it("a copy has a time limit and a clear code, and never leaves a partial file", async () => {
  const live = join(dir, "hub.db");
  const db = new DatabaseSync(live);
  db.exec("CREATE TABLE t (v BLOB)");
  for (let i = 0; i < 40; i += 1) db.exec("INSERT INTO t VALUES (randomblob(1000000))");
  db.close();
  const out = join(dir, "backup", "c.db");
  await expect(copyStore(live, out, 1)).rejects.toMatchObject({ code: "copy_timeout" });
  await expect(copyStore(join(dir, "nothing", "x.db"), out)).rejects.toBeInstanceOf(
    UpdateStoreError,
  );
  expect(existsSync(out)).toBe(false);
  expect(await copyStore(live, out)).toBe(0);
  expect(readdirSync(join(dir, "backup"))).toEqual(["c.db"]);
});

it("a failed rename gives the WAL of the newer store back", async () => {
  const live = join(dir, "hub.db");
  const copy = join(dir, "copy.db");
  const db = new DatabaseSync(copy);
  db.exec("CREATE TABLE t (v TEXT)");
  db.close();
  // The store's place cannot take a file: the rename fails after the WAL was moved aside.
  mkdirSync(join(live, "inner"), { recursive: true });
  writeFileSync(`${live}-wal`, "newer writes");
  expect(() => restoreStore(copy, live)).toThrow(UpdateStoreError);
  expect(existsSync(`${live}-wal`)).toBe(true);
  expect(existsSync(`${live}-wal.replaced`)).toBe(false);
  expect(existsSync(`${live}.restoring`)).toBe(false);
});

it("a copy of a WAL store leaves no -wal or -shm beside it, and removing a copy removes them too", async () => {
  const live = join(dir, "hub.db");
  const db = new DatabaseSync(live);
  db.exec("PRAGMA journal_mode = WAL; CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('a')");
  const copy = join(dir, "backup", "copy.db");
  await copyStore(live, copy);
  db.close();
  expect(readdirSync(join(dir, "backup"))).toEqual(["copy.db"]);
  // Reading it later (a rollback does) brings the files back; the removal takes them along.
  readStoreSchema(copy);
  removeStoreFiles(copy);
  expect(readdirSync(join(dir, "backup"))).toEqual([]);
});
