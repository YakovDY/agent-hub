import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getMeta, openStore, readUserVersion, StoreTooNewError, setMeta } from "./db.ts";
import { DEFAULT_MIGRATIONS_DIR, listMigrations, MigrationError } from "./migrate.ts";
import { removePromptlessGhosts } from "./sessions.ts";

const E01_TABLES = [
  "artifacts",
  "attention_requests",
  "commands",
  "devices",
  "freshness_hourly",
  "hosts",
  "hub_messages",
  "load_samples",
  "meta",
  "metric_events",
  "projects",
  "provider_state",
  "push_subscriptions",
  "session_setting_events",
  "session_settings",
  "sessions",
  "subagents",
  "uploads",
  "watchdog_events",
];
const INIT_SQL = join(fileURLToPath(DEFAULT_MIGRATIONS_DIR), "0001-init.sql");

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function tablesOf(db: Database): Array<{ name: string; strict: number }> {
  return db
    .prepare(
      "SELECT name, strict FROM pragma_table_list WHERE schema = 'main' AND type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all() as Array<{ name: string; strict: number }>;
}

describe("store and migration runner", () => {
  let dir: string;
  let dbPath: string;
  let backupDir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "agent-hub-store-"));
    dbPath = join(dir, "hub.db");
    backupDir = join(dir, "backup");
    mkdirSync(backupDir);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function migrationsDir(extra: Record<string, string> = {}): string {
    const path = join(dir, `migrations-${Object.keys(extra).length}`);
    mkdirSync(path, { recursive: true });
    copyFileSync(INIT_SQL, join(path, "0001-init.sql"));
    for (const [name, sql] of Object.entries(extra)) writeFileSync(join(path, name), sql);
    return path;
  }

  it("creates a fresh store at the latest user_version with every table STRICT, in WAL", async () => {
    const db = await openStore({ path: dbPath, backupDir });
    try {
      expect(readUserVersion(db)).toBe(25);
      expect(tablesOf(db)).toEqual(E01_TABLES.map((name) => ({ name, strict: 1 })));
      expect(db.prepare("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
      expect(db.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
      expect(db.prepare("PRAGMA synchronous").get()).toEqual({ synchronous: 1 });
      setMeta(db, "last_clean_shutdown_at", "1");
      setMeta(db, "last_clean_shutdown_at", "2");
      expect(getMeta(db, "last_clean_shutdown_at")).toBe("2");
      expect(getMeta(db, "missing")).toBeNull();
    } finally {
      db.close();
    }
    expect(existsSync(join(backupDir, "hub-pre-0001.db"))).toBe(true);
  });

  it("enforces the schema's checks and foreign keys", async () => {
    const db = await openStore({ path: dbPath, backupDir });
    try {
      const insert = db.prepare(
        "INSERT INTO projects (id, root_path, name, color, created_at, updated_at) VALUES (?, ?, 'p', ?, 1, 1)",
      );
      insert.run("prj_1", "/a", "#E5484D");
      expect(() => insert.run("prj_2", "/b", "#e5484d")).toThrow();
      expect(() => insert.run("prj_3", "/a", "#E5484D")).toThrow();
      expect(() =>
        db
          .prepare(
            "INSERT INTO sessions (session_id, project_id, cwd, origin, state, state_since, activity_kind, activity_since, live, holder, first_seen_at, last_activity_at, updated_at) VALUES ('s', 'prj_missing', '/a', 'cli', 'idle', 1, 'idle', 1, 0, 'none', 1, 1, 1)",
          )
          .run(),
      ).toThrow();
    } finally {
      db.close();
    }
  });

  it("0018 gives every existing project the dome (AD-93)", async () => {
    const upTo17 = join(dir, "migrations-17");
    mkdirSync(upTo17);
    for (const m of listMigrations()) {
      if (m.version <= 17) writeFileSync(join(upTo17, m.name), m.sql);
    }
    const old = await openStore({ path: dbPath, backupDir, migrationsDir: upTo17 });
    old
      .prepare(
        "INSERT INTO projects (id, root_path, name, color, palette_index, created_at, updated_at) VALUES ('prj_a', '/a', 'a', '#E5484D', 0, 1, 1)",
      )
      .run();
    old.close();
    const db = await openStore({ path: dbPath, backupDir });
    try {
      expect(readUserVersion(db)).toBe(25);
      expect(db.prepare("SELECT shape FROM projects").all()).toEqual([{ shape: "dome" }]);
    } finally {
      db.close();
    }
  });

  it("0020 gives every existing project the FB-50 defaults", async () => {
    const upTo19 = join(dir, "migrations-19");
    mkdirSync(upTo19);
    for (const m of listMigrations()) {
      if (m.version <= 19) writeFileSync(join(upTo19, m.name), m.sql);
    }
    const old = await openStore({ path: dbPath, backupDir, migrationsDir: upTo19 });
    old
      .prepare(
        "INSERT INTO projects (id, root_path, name, color, palette_index, created_at, updated_at) VALUES ('prj_a', '/a', 'a', '#E5484D', 0, 1, 1)",
      )
      .run();
    old.close();
    const db = await openStore({ path: dbPath, backupDir });
    try {
      expect(readUserVersion(db)).toBe(25);
      expect(
        db.prepare("SELECT ignored_folders, sleep_sweep_ms, group_asleep FROM projects").all(),
      ).toEqual([{ ignored_folders: "[]", sleep_sweep_ms: 86_400_000, group_asleep: 1 }]);
    } finally {
      db.close();
    }
  });

  it("0021 adds an empty hub title to existing sessions (FB-57)", async () => {
    const upTo20 = join(dir, "migrations-20");
    mkdirSync(upTo20);
    for (const m of listMigrations()) {
      if (m.version <= 20) writeFileSync(join(upTo20, m.name), m.sql);
    }
    const old = await openStore({ path: dbPath, backupDir, migrationsDir: upTo20 });
    old
      .prepare(
        "INSERT INTO projects (id, root_path, name, color, palette_index, created_at, updated_at) VALUES ('prj_a', '/a', 'a', '#E5484D', 0, 1, 1)",
      )
      .run();
    old
      .prepare(
        `INSERT INTO sessions (session_id, project_id, cwd, title, origin, state, state_since, activity_kind,
           activity_since, live, holder, first_seen_at, last_activity_at, updated_at)
         VALUES ('s1', 'prj_a', '/a', 'T', 'cli', 'idle', 1, 'idle', 1, 0, 'none', 1, 1, 1)`,
      )
      .run();
    old.close();
    const db = await openStore({ path: dbPath, backupDir });
    try {
      expect(readUserVersion(db)).toBe(25);
      expect(db.prepare("SELECT title, hub_title FROM sessions").all()).toEqual([
        { title: "T", hub_title: null },
      ]);
    } finally {
      db.close();
    }
  });

  it("backs up before a pending migration and ends at N+1", async () => {
    const first = await openStore({ path: dbPath, backupDir, migrationsDir: migrationsDir() });
    setMeta(first, "install_id", "x");
    first.close();

    const next = migrationsDir({
      "0002-extra.sql": "CREATE TABLE extra (id INTEGER PRIMARY KEY) STRICT;",
    });
    const db = await openStore({ path: dbPath, backupDir, migrationsDir: next });
    try {
      expect(readUserVersion(db)).toBe(2);
      expect(tablesOf(db).map((t) => t.name)).toContain("extra");
      expect(getMeta(db, "install_id")).toBe("x");
    } finally {
      db.close();
    }

    const backupDb = new Database(join(backupDir, "hub-pre-0002.db"), { readOnly: true });
    try {
      expect(readUserVersion(backupDb)).toBe(1);
      expect(tablesOf(backupDb).map((t) => t.name)).not.toContain("extra");
      expect(getMeta(backupDb, "install_id")).toBe("x");
    } finally {
      backupDb.close();
    }
  });

  it("rolls a failed migration back and keeps the previous version", async () => {
    (await openStore({ path: dbPath, backupDir, migrationsDir: migrationsDir() })).close();
    const broken = migrationsDir({
      "0002-broken.sql":
        "CREATE TABLE extra (id INTEGER PRIMARY KEY) STRICT;\nINSERT INTO nope VALUES (1);",
    });

    const error = await openStore({ path: dbPath, backupDir, migrationsDir: broken }).catch(
      (e) => e,
    );
    expect(error).toBeInstanceOf(MigrationError);
    expect((error as MigrationError).version).toBe(2);

    const db = new Database(dbPath);
    try {
      expect(readUserVersion(db)).toBe(1);
      expect(tablesOf(db).map((t) => t.name)).not.toContain("extra");
    } finally {
      db.close();
    }
    expect(existsSync(join(backupDir, "hub-pre-0002.db"))).toBe(true);
  });

  it("refuses a store newer than the code and leaves its bytes unchanged", async () => {
    const seed = new Database(dbPath);
    seed.exec("CREATE TABLE future (x INTEGER) STRICT; PRAGMA user_version = 99;");
    seed.close();
    const before = sha256(dbPath);

    const error = await openStore({ path: dbPath, backupDir }).catch((e) => e);
    expect(error).toBeInstanceOf(StoreTooNewError);
    expect(error).toMatchObject({ code: "store_too_new", userVersion: 99, highestMigration: 25 });
    expect(sha256(dbPath)).toBe(before);
    expect(existsSync(`${dbPath}-wal`)).toBe(false);
    expect(existsSync(join(backupDir, "hub-pre-0001.db"))).toBe(false);
  });

  describe("0025 hosts and census into provider_state (FB-49 P4b-3)", () => {
    const stateOf = (db: Database) =>
      db
        .prepare(
          "SELECT key, value_json FROM provider_state WHERE provider = 'claude' ORDER BY key",
        )
        .all() as Array<{ key: string; value_json: string }>;

    async function v24Store(): Promise<Database> {
      const upTo24 = join(dir, "migrations-24");
      mkdirSync(upTo24, { recursive: true });
      for (const m of listMigrations()) {
        if (m.version <= 24) writeFileSync(join(upTo24, m.name), m.sql);
      }
      const old = await openStore({ path: dbPath, backupDir, migrationsDir: upTo24 });
      expect(readUserVersion(old)).toBe(24);
      old
        .prepare(
          "INSERT INTO projects (id, root_path, name, color, palette_index, created_at, updated_at) VALUES ('prj_a', '/a', 'a', '#E5484D', 0, 1, 1)",
        )
        .run();
      const session = old.prepare(
        "INSERT INTO sessions (session_id, project_id, cwd, origin, state, state_since, activity_kind, activity_since, live, holder, first_seen_at, last_activity_at, updated_at, prompted) VALUES (?, 'prj_a', '/a', 'cli', 'idle', 1, 'idle', 1, 0, 'none', 1, 1, 1, ?)",
      );
      for (const [id, prompted] of [
        ["s_open", null],
        ["s_ended", 0],
        ["s_none", null],
        ["s_prompted", 1],
        ["s_zero", 0],
      ] as const) {
        session.run(id, prompted);
      }
      const host = old.prepare(
        "INSERT INTO hosts (session_id, host_pid, claude_pid, socket_path, origin, started_at, ended_at, exit_reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      );
      host.run("s_open", 100, 101, "/h/s_open.sock", "launch", 5, null, null);
      host.run("s_ended", 200, null, "/h/s_ended.sock", "continue", 6, 9, "idle_stop");
      host.run("s_zero", 300, null, "/h/s_zero.sock", "continue", 7, null, null);
      return old;
    }

    it("copies open hosts and the census, backfills prompted, drops nothing", async () => {
      const census = '{"v":2,"events":{"Stop":{"cwd":5}}}';
      const old = await v24Store();
      setMeta(old, "hook_field_census", census);
      old.close();
      const db = await openStore({ path: dbPath, backupDir });
      try {
        expect(readUserVersion(db)).toBe(25);
        const rows = stateOf(db);
        expect(rows.map((row) => row.key)).toEqual([
          "hookFieldCensus",
          "host/s_open",
          "host/s_zero",
        ]);
        expect(JSON.parse(rows[1]?.value_json ?? "")).toEqual({
          hostPid: 100,
          claudePid: 101,
          socketPath: "/h/s_open.sock",
          origin: "launch",
          startedAt: 5,
        });
        expect(JSON.parse(rows[2]?.value_json ?? "")).toMatchObject({
          hostPid: 300,
          claudePid: null,
          origin: "continue",
        });
        expect(rows[0]?.value_json).toBe(census);
        // Any `hosts` row (open or ended) marks the session prompted; the others keep theirs.
        expect(
          db.prepare("SELECT session_id, prompted FROM sessions ORDER BY session_id").all(),
        ).toEqual([
          { session_id: "s_ended", prompted: 1 },
          { session_id: "s_none", prompted: null },
          { session_id: "s_open", prompted: 1 },
          { session_id: "s_prompted", prompted: 1 },
          { session_id: "s_zero", prompted: 1 },
        ]);
        // The ghost rule reads only that mark now: just the never-hosted legacy row goes.
        expect(removePromptlessGhosts(db, 1_000_000)).toBe(1);
        expect(
          db.prepare("SELECT session_id FROM sessions WHERE removed_at IS NOT NULL").all(),
        ).toEqual([{ session_id: "s_none" }]);
        // Nothing dropped: the table and the meta key stay as they were.
        expect(db.prepare("SELECT COUNT(*) AS n FROM hosts").get()).toEqual({ n: 3 });
        expect(db.prepare("SELECT COUNT(*) AS n FROM hosts WHERE ended_at IS NULL").get()).toEqual({
          n: 2,
        });
        expect(getMeta(db, "hook_field_census")).toBe(census);
      } finally {
        db.close();
      }
    });

    it("copies the E01 census shape and skips invalid JSON", async () => {
      const e01 = '{"Stop":["cwd","session_id"]}';
      const old = await v24Store();
      setMeta(old, "hook_field_census", e01);
      old.close();
      const first = await openStore({ path: dbPath, backupDir });
      expect(stateOf(first).find((row) => row.key === "hookFieldCensus")?.value_json).toBe(e01);
      first.close();

      for (const file of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) rmSync(file, { force: true });
      const old2 = await v24Store();
      setMeta(old2, "hook_field_census", "{not json");
      old2.close();
      const second = await openStore({ path: dbPath, backupDir });
      try {
        expect(stateOf(second).map((row) => row.key)).toEqual(["host/s_open", "host/s_zero"]);
      } finally {
        second.close();
      }
    });

    it("runs again on a store put back to user_version 24 without failing", async () => {
      const old = await v24Store();
      old.close();
      const first = await openStore({ path: dbPath, backupDir });
      // The plugin ended one host and the older build ran: the table's open rows win again.
      first.prepare("DELETE FROM provider_state WHERE key = 'host/s_zero'").run();
      first.prepare("UPDATE provider_state SET value_json = '{}' WHERE key = 'host/s_open'").run();
      first.exec("PRAGMA user_version = 24");
      first.close();
      const db = await openStore({ path: dbPath, backupDir });
      try {
        expect(readUserVersion(db)).toBe(25);
        const rows = stateOf(db);
        expect(rows.map((row) => row.key)).toEqual(["host/s_open", "host/s_zero"]);
        expect(JSON.parse(rows[0]?.value_json ?? "")).toMatchObject({ hostPid: 100 });
      } finally {
        db.close();
      }
    });
  });

  it("lists migrations in order and refuses gaps", () => {
    expect(listMigrations().map((m) => m.version)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25,
    ]);
    const gap = migrationsDir({ "0003-gap.sql": "SELECT 1;" });
    expect(() => listMigrations(gap)).toThrow(/numbering/);
  });

  it("0016 nulls stored titles of every origin except hub (FB-5)", () => {
    const sql = readFileSync(
      join(fileURLToPath(DEFAULT_MIGRATIONS_DIR), "0016-fb5-titles.sql"),
      "utf8",
    );
    const db = new Database(":memory:");
    db.exec("CREATE TABLE sessions (session_id TEXT, origin TEXT, title TEXT);");
    db.exec(
      "INSERT INTO sessions VALUES ('a','plugin','Hook'),('b','hub','Launch'),('c','cli','Poll'),('d','unknown',NULL);",
    );
    db.exec(sql);
    expect(db.prepare("SELECT session_id, title FROM sessions ORDER BY session_id").all()).toEqual([
      { session_id: "a", title: null },
      { session_id: "b", title: "Launch" },
      { session_id: "c", title: null },
      { session_id: "d", title: null },
    ]);
    db.close();
  });
});
