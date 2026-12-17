import { Database } from "node:sqlite";
import { fileGuard } from "@agent-hub/platform/fs";
import type { Logger } from "../log.ts";
import { applyMigrations, listMigrations, type MigrationsDir } from "./migrate.ts";

export type Db = Database;

/** `hub.db` was written by a newer core than this one (exit 78). */
export class StoreTooNewError extends Error {
  readonly code = "store_too_new";
  readonly userVersion: number;
  readonly highestMigration: number;
  constructor(userVersion: number, highestMigration: number) {
    super(`store user_version ${userVersion} > highest migration ${highestMigration}`);
    this.name = "StoreTooNewError";
    this.userVersion = userVersion;
    this.highestMigration = highestMigration;
  }
}

export interface OpenStoreOptions {
  path: string;
  backupDir: string;
  migrationsDir?: MigrationsDir;
  log?: Logger;
}

export function readUserVersion(db: Db): number {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number } | undefined;
  return row?.user_version ?? 0;
}

/**
 * Opens `hub.db`, refuses a newer store before anything writes (WAL switch included),
 * then switches to WAL and applies pending migrations, each after a backup.
 */
export async function openStore(options: OpenStoreOptions): Promise<Db> {
  const migrations = listMigrations(options.migrationsDir);
  const highest = migrations.at(-1)?.version ?? 0;

  const db = new Database(options.path, { timeout: 2000, enableForeignKeyConstraints: true });
  try {
    const current = readUserVersion(db);
    if (current > highest) throw new StoreTooNewError(current, highest);

    fileGuard.secureFileSync(options.path);
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA synchronous = NORMAL");
    await applyMigrations(db, migrations, {
      current,
      backupDir: options.backupDir,
      ...(options.log ? { log: options.log } : {}),
    });
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function getMeta(db: Db, key: string): string | null {
  const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as
    | { value: string }
    | undefined;
  return row?.value ?? null;
}

export function setMeta(db: Db, key: string, value: string): void {
  db.prepare(
    "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
  ).run(key, value);
}
