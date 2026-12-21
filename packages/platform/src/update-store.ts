/**
 * FB-64 D4: the database as the updater touches it. The core is stopped when these run. A copy is
 * made with SQLite's own `backup` (the WAL is folded in, as the pre-migration backup does) into a
 * `.part` file that becomes the copy only when it reads back; a restore puts a copy back as one
 * rename, in an order a power loss cannot turn into a stale WAL replayed over the older store.
 */
import { randomBytes } from "node:crypto";
import {
  closeSync,
  copyFileSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
} from "node:fs";
import { dirname } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { fileGuard } from "./fs.ts";

/** `copy` (the copy failed or cannot be read), `copy_timeout` (it took too long), `restore`. */
export class UpdateStoreError extends Error {
  readonly code: "copy" | "copy_timeout" | "restore";
  constructor(code: UpdateStoreError["code"], message: string) {
    super(message);
    this.name = "UpdateStoreError";
    this.code = code;
  }
}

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

/**
 * Copies the store at `source` to `dest` with SQLite's backup; returns the copy's schema version.
 * Never takes longer than `timeoutMs` (default 10 minutes) to answer: the copy is `copy_timeout`
 * then (the source is only read, so an abandoned copy harms nothing; its `.part` file is removed).
 */
export async function copyStore(
  source: string,
  dest: string,
  timeoutMs = 10 * 60_000,
): Promise<number> {
  mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
  // A name of its own: a copy that timed out may still be writing when the next one starts.
  const part = `${dest}.part-${randomBytes(4).toString("hex")}`;
  let timer: NodeJS.Timeout | undefined;
  let abandoned = false;
  try {
    const open = new DatabaseSync(source);
    const work = backup(open, part).finally(() => {
      try {
        open.close();
      } catch {
        // closed already
      }
      if (abandoned) removePart(part);
    });
    work.catch(() => {});
    const limit = new Promise<never>((_, fail) => {
      timer = setTimeout(() => {
        abandoned = true;
        fail(new UpdateStoreError("copy_timeout", "the copy of the store took too long"));
      }, timeoutMs);
    });
    await Promise.race([work, limit]);
    syncFile(part);
    rmSync(dest, { force: true });
    renameSync(part, dest);
    fileGuard.fsyncDir(dirname(dest));
    const schema = readStoreSchema(dest);
    // Reading a WAL store read-only leaves its empty `-wal` and `-shm` beside it for good.
    removeStoreFiles(dest, ["-wal", "-shm"]);
    if (schema === null) {
      rmSync(dest, { force: true });
      throw new UpdateStoreError("copy", "the copy of the store cannot be read");
    }
    return schema;
  } catch (error) {
    removePart(part);
    if (error instanceof UpdateStoreError) throw error;
    throw new UpdateStoreError("copy", error instanceof Error ? error.message : String(error));
  } finally {
    clearTimeout(timer);
  }
}

/** The files SQLite keeps beside a store; `""` is the store itself. */
export function removeStoreFiles(
  path: string,
  suffixes: readonly string[] = ["", "-journal", "-wal", "-shm"],
): void {
  for (const suffix of suffixes) rmSync(`${path}${suffix}`, { force: true });
}

/** A half-made copy with the files SQLite keeps beside it. */
function removePart(part: string): void {
  removeStoreFiles(part);
}

function syncFile(path: string): void {
  const fd = openSync(path, "r+");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * Puts the copy at `copy` in place of the store at `dest` (the core is stopped). The copy is
 * written beside the store under a temp name and synced (file and folder) before anything of the
 * live store is touched. Then the live `-wal` is moved aside (so it can never be replayed over
 * the older store), the copy is renamed over the store in one step, the folder is synced, and
 * only then the `-shm` and the moved WAL are removed. A power loss leaves either the newer
 * store with its WAL kept under `-wal.replaced` (nothing lost, the run restores again) or the
 * older store alone.
 */
export function restoreStore(copy: string, dest: string): void {
  const temp = `${dest}.restoring`;
  try {
    rmSync(temp, { force: true });
    copyFileSync(copy, temp);
    syncFile(temp);
    fileGuard.fsyncDir(dirname(dest));
    const aside = `${dest}-wal.replaced`;
    let moved = false;
    try {
      renameSync(`${dest}-wal`, aside);
      moved = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    try {
      renameSync(temp, dest);
    } catch (error) {
      // The newer store keeps its WAL when the copy could not be put in place.
      if (moved) {
        try {
          renameSync(aside, `${dest}-wal`);
        } catch {
          // left as `-wal.replaced`: the next restore of the way back sees it
        }
      }
      throw error;
    }
    fileGuard.fsyncDir(dirname(dest));
    rmSync(`${dest}-shm`, { force: true });
    rmSync(aside, { force: true });
  } catch (error) {
    rmSync(temp, { force: true });
    throw new UpdateStoreError("restore", error instanceof Error ? error.message : String(error));
  }
}
