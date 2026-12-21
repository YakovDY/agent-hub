/**
 * FB-64 D4: `core --check-store <file>`: opens that one database file (a copy the updater made),
 * applies the migrations, closes it and says so in one JSON line. No lock, no ports, no plugins,
 * no log, and no backup files beside it (the migration backups go to a temporary folder that is
 * removed). Exit 0 with `{"schema": n}`; exit 1 with `{"code": "..."}`.
 */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore, StoreTooNewError } from "./store/db.ts";
import { MigrationError } from "./store/migrate.ts";

export async function checkStore(
  file: string | undefined,
): Promise<{ code: number; line: string }> {
  if (file === undefined || file === "") return fail("usage");
  if (!existsSync(file)) return fail("not_found");
  const scratch = mkdtempSync(join(tmpdir(), "agent-hub-check-"));
  try {
    const db = await openStore({ path: file, backupDir: scratch });
    try {
      const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
      db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      return { code: 0, line: JSON.stringify({ schema: row.user_version }) };
    } finally {
      db.close();
    }
  } catch (error) {
    if (error instanceof StoreTooNewError) return fail("store_too_new");
    if (error instanceof MigrationError) return fail("migration_failed");
    return fail("store_open_failed");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function fail(code: string): { code: number; line: string } {
  return { code: 1, line: JSON.stringify({ code }) };
}
