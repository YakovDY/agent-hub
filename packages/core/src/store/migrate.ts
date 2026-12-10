import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { backup } from "node:sqlite";
import { fileURLToPath } from "node:url";
import type { Logger } from "../log.ts";
import type { Db } from "./db.ts";

/** A directory as path or `file:` URL. */
export type MigrationsDir = string | URL;

/** `packages/core/migrations/`, from both `src/store/` and `dist/store/`. */
export const DEFAULT_MIGRATIONS_DIR = new URL("../../migrations/", import.meta.url);

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

/** A migration file failed; its transaction was rolled back. */
export class MigrationError extends Error {
  readonly code = "migration_failed";
  readonly version: number;
  readonly sqliteCode: string | undefined;
  constructor(version: number, cause: unknown) {
    super(`migration ${version} failed`, { cause });
    this.name = "MigrationError";
    this.version = version;
    const errcode = (cause as { errcode?: unknown } | null)?.errcode;
    this.sqliteCode = typeof errcode === "number" ? `sqlite_${errcode}` : undefined;
  }
}

const FILE_PATTERN = /^(\d{4})-[a-z0-9-]+\.sql$/;

export function pad4(version: number): string {
  return String(version).padStart(4, "0");
}

/** Reads `NNNN-<name>.sql` files in order; numbers must run 1..N without gaps. */
export function listMigrations(dir: MigrationsDir = DEFAULT_MIGRATIONS_DIR): Migration[] {
  const path = typeof dir === "string" ? dir : fileURLToPath(dir);
  const migrations = readdirSync(path)
    .map((name) => ({ name, match: FILE_PATTERN.exec(name) }))
    .filter((entry): entry is { name: string; match: RegExpExecArray } => entry.match !== null)
    .map(({ name, match }) => ({
      version: Number(match[1]),
      name,
      sql: readFileSync(join(path, name), "utf8"),
    }))
    .sort((a, b) => a.version - b.version);
  migrations.forEach((migration, index) => {
    if (migration.version !== index + 1) {
      throw new Error(
        `migration numbering broken at ${migration.name}: expected ${pad4(index + 1)}`,
      );
    }
  });
  return migrations;
}

export interface ApplyOptions {
  current: number;
  backupDir: string;
  log?: Logger;
}

/**
 * Applies every migration above `current`. Before each one it writes
 * `backup/hub-pre-<NNNN>.db`; each file runs in `BEGIN IMMEDIATE ... COMMIT` together with
 * `PRAGMA user_version = NNNN`, so a failure leaves the store at the previous version.
 */
export async function applyMigrations(
  db: Db,
  migrations: Migration[],
  options: ApplyOptions,
): Promise<number> {
  let version = options.current;
  for (const migration of migrations) {
    if (migration.version <= version) continue;
    const backupPath = join(options.backupDir, `hub-pre-${pad4(migration.version)}.db`);
    rmSync(backupPath, { force: true });
    await backup(db, backupPath);
    options.log?.info("store_backup_written", {
      kind: "pre_migration",
      version: migration.version,
    });

    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(migration.sql);
      db.exec(`PRAGMA user_version = ${migration.version}`);
      db.exec("COMMIT");
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw new MigrationError(migration.version, error);
    }
    version = migration.version;
    options.log?.info("store_migrated", { version });
  }
  return version;
}
