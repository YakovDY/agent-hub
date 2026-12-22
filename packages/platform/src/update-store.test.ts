import {
  copyFileSync,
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

/** The tables a restore looks at, as a core of the given age has them. */
function store(path: string, age: "no-roles" | "roles" | "rights", devices: string[][]) {
  const db = new DatabaseSync(path);
  const extra = { "no-roles": "", roles: ", role TEXT", rights: ", role TEXT, rights TEXT" }[age];
  db.exec(
    `PRAGMA journal_mode = WAL; CREATE TABLE devices (id TEXT PRIMARY KEY${extra});
     CREATE TABLE push_subscriptions (device_id TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE)`,
  );
  for (const [id, ...rest] of devices) {
    db.prepare(`INSERT INTO devices VALUES (?${", ?".repeat(rest.length)})`).run(
      id as string,
      ...rest,
    );
    db.prepare("INSERT INTO push_subscriptions VALUES (?)").run(id as string);
  }
  return db;
}

function read(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  const devices = db.prepare("SELECT * FROM devices ORDER BY id").all();
  const push = db.prepare("SELECT device_id FROM push_subscriptions ORDER BY device_id").all();
  db.close();
  return { devices: devices.map((row) => ({ ...row })), push: push.map((row) => row.device_id) };
}

it("a restore never gives a removed device, a role or a right back", () => {
  const copy = join(dir, "copy.db");
  store(copy, "rights", [
    ["gone", "person", ""],
    ["kept", "person", ""],
    ["limited", "core", "control projects"],
    ["lowered", "person", ""],
  ]).close();
  const live = join(dir, "hub.db");
  // Still open: the removal is only in the WAL, as after a killed core.
  const db = store(live, "rights", [
    ["gone", "person", ""],
    ["kept", "person", ""],
    ["limited", "core", "control"],
    ["lowered", "core", ""],
    ["new", "person", ""],
  ]);
  db.exec("DELETE FROM devices WHERE id = 'gone'");
  expect(restoreStore(copy, live).revocationsKept).toBe(true);
  db.close();
  expect(read(live)).toEqual({
    devices: [
      { id: "kept", role: "person", rights: "" },
      { id: "limited", role: "core", rights: "control" },
      { id: "lowered", role: "core", rights: "" },
    ],
    push: ["kept", "limited", "lowered"],
  });
});

it("removes a lesser device that an older schema could only hold as a person's", () => {
  const copy = join(dir, "copy.db");
  store(copy, "no-roles", [["gone"], ["kept"], ["lowered"]]).close();
  const live = join(dir, "hub.db");
  store(live, "roles", [
    ["kept", "person"],
    ["lowered", "core"],
  ]).close();
  expect(restoreStore(copy, live).revocationsKept).toBe(true);
  expect(read(live)).toEqual({ devices: [{ id: "kept" }], push: ["kept"] });
});

it("finishes a restore cut between its renames with the removals still in the WAL", () => {
  const copy = join(dir, "copy.db");
  store(copy, "roles", [
    ["gone", "person"],
    ["kept", "person"],
  ]).close();
  const source = join(dir, "source.db");
  const db = store(source, "roles", [
    ["gone", "person"],
    ["kept", "person"],
  ]);
  db.exec("PRAGMA wal_checkpoint(TRUNCATE); DELETE FROM devices WHERE id = 'gone'");
  const live = join(dir, "hub.db");
  // As the cut left it: the store, its WAL moved aside, the temp copy still there.
  copyFileSync(source, live);
  copyFileSync(`${source}-wal`, `${live}-wal.replaced`);
  copyFileSync(copy, `${live}.restoring`);
  db.close();
  expect(restoreStore(copy, live).revocationsKept).toBe(true);
  expect(read(live).devices).toEqual([{ id: "kept", role: "person" }]);
});

it("restores the copy as it is and says so when the live store cannot be read", () => {
  const copy = join(dir, "copy.db");
  store(copy, "roles", [["kept", "person"]]).close();
  const live = join(dir, "hub.db");
  writeFileSync(live, "not a database at all, only some text that is long enough".repeat(20));
  expect(restoreStore(copy, live).revocationsKept).toBe(false);
  expect(read(live).devices).toEqual([{ id: "kept", role: "person" }]);
});

it("keeps a switched-off notification off", () => {
  const copy = join(dir, "copy.db");
  store(copy, "roles", [
    ["kept", "person"],
    ["quiet", "person"],
  ]).close();
  const live = join(dir, "hub.db");
  const db = store(live, "rights", [
    ["kept", "person", ""],
    ["quiet", "person", ""],
  ]);
  db.exec("DELETE FROM push_subscriptions WHERE device_id = 'quiet'");
  db.close();
  restoreStore(copy, live);
  expect(read(live).push).toEqual(["kept"]);
  expect(read(live).devices).toHaveLength(2);
});

it("the way back of a rollback keeps what was paired since the older copy", () => {
  const older = join(dir, "older.db");
  store(older, "no-roles", [["gone"], ["kept"], ["later"], ["hub"]]).close();
  const live = join(dir, "hub.db");
  const now = [
    ["hub", "core", "control"],
    ["kept", "person", ""],
    ["later", "person", ""],
    ["new", "person", ""],
  ];
  store(live, "rights", now).close();
  const newer = join(dir, "newer.db");
  store(newer, "rights", now).close();
  const { devices } = restoreStore(older, live);
  expect(devices.toSorted()).toEqual(["kept", "later"]);
  // Removed while the older version ran.
  const db = new DatabaseSync(live);
  db.exec("DELETE FROM devices WHERE id = 'later'");
  db.close();
  restoreStore(newer, live, devices);
  expect(read(live)).toEqual({
    devices: [
      { id: "hub", role: "core", rights: "control" },
      { id: "kept", role: "person", rights: "" },
      { id: "new", role: "person", rights: "" },
    ],
    push: ["hub", "kept", "new"],
  });
});

it("restores a copy or over a store that has no tables of devices", () => {
  const plain = (path: string) => {
    const db = new DatabaseSync(path);
    db.exec("CREATE TABLE t (v TEXT)");
    db.close();
  };
  const copy = join(dir, "copy.db");
  const live = join(dir, "hub.db");
  plain(copy);
  store(live, "rights", [["kept", "person", ""]]).close();
  expect(restoreStore(copy, live)).toEqual({ revocationsKept: true, devices: [] });
  store(join(dir, "full.db"), "roles", [["kept", "person"]]).close();
  // The live one names no devices: nothing can be said about them.
  expect(restoreStore(join(dir, "full.db"), live)).toEqual({
    revocationsKept: false,
    devices: ["kept"],
  });
});
