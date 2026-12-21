/**
 * FB-64 D4: the database as the updater touches it. The core is stopped when these run. A copy is
 * made with SQLite's own `backup` (the WAL is folded in, as the pre-migration backup does); a
 * restore puts a copy back as one rename and removes the old `-wal` and `-shm`.
 */
import { copyFileSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";

/** `PRAGMA user_version` of the database at `path`, or null when it cannot be read. */
export function readStoreSchema(path: string): number | null {
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    const row = db.prepare("PRAGMA user_version").get() as { user_version?: number } | undefined;
    return typeof row?.user_version === "number" ? row.user_version : null;
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {
      // closed already
    }
  }
}

/** Copies the store at `source` to `dest` with SQLite's backup; returns the copy's schema version. */
export async function copyStore(source: string, dest: string): Promise<number> {
  mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
  rmSync(dest, { force: true });
  const db = new DatabaseSync(source);
  try {
    await backup(db, dest);
  } finally {
    db.close();
  }
  const schema = readStoreSchema(dest);
  if (schema === null) throw new Error("the copy of the store cannot be read");
  return schema;
}

/** Puts the copy at `copy` in place of the store at `dest` (the core is stopped). */
export function restoreStore(copy: string, dest: string): void {
  const temp = `${dest}.restoring`;
  copyFileSync(copy, temp);
  rmSync(`${dest}-wal`, { force: true });
  rmSync(`${dest}-shm`, { force: true });
  renameSync(temp, dest);
}
