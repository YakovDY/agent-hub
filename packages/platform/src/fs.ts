import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { type FileHandle, lstat, open } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { osKind } from "./os.ts";

/**
 * File defences behind one interface. darwin and linux keep the plain POSIX calls (`O_NOFOLLOW`,
 * `chmod`, one `rename`). win32 has no `O_NOFOLLOW` and no POSIX modes, so it checks with
 * `lstat` plus a device/inode comparison after the open, treats modes as a no-op and retries a
 * rename that a scanner or indexer holds. Windows confidentiality is a best effort that relies
 * on the user-profile ACL until story X10 adds the `icacls` grant and the doctor check.
 */

export interface FileGuardDeps {
  platform?: string;
  open?: typeof open;
  lstat?: typeof lstat;
  chmodSync?: (path: string, mode: number) => void;
  mkdirSync?: (path: string, options: { recursive: true; mode: number }) => unknown;
  renameSync?: (from: string, to: string) => void;
  rmSync?: (path: string, options: { force: true }) => void;
  openSync?: (path: string, flags: string, mode?: number) => number;
  writeSync?: (fd: number, buffer: Buffer, offset: number) => number;
  fsyncSync?: (fd: number) => void;
  closeSync?: (fd: number) => void;
  /** Blocks the thread for `ms` (default `Atomics.wait`). */
  sleepSync?: (ms: number) => void;
}

export interface FileGuard {
  /** Opens `path` refusing a final symlink: `ELOOP` on every OS. */
  openConfined(path: string, flags: number, mode?: number): Promise<FileHandle>;
  /** Creates (recursively) and restricts a directory to the user: 0700 on POSIX. */
  secureDir(path: string): Promise<void>;
  secureDirSync(path: string): void;
  /** Restricts an existing file to the user: 0600 on POSIX, a no-op on win32. */
  secureFile(path: string): Promise<void>;
  secureFileSync(path: string): void;
  /** True when group/other bits are set on `mode` (always false on win32). */
  hasLooseMode(mode: number): boolean;
  /** Renames over `to`; win32 retries `EPERM`/`EBUSY`/`EACCES`, POSIX renames once. */
  renameReplace(from: string, to: string): void;
  /** Best-effort directory fsync; nothing on win32. */
  fsyncDir(dir: string): void;
  /** Temp file next to `path`, fsync, `renameReplace`, `fsyncDir`; does not follow symlinks. */
  writeAtomic(path: string, bytes: Buffer, mode: number): void;
}

const RETRY_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const RETRY_DELAYS_MS = [10, 20, 40, 80];

function defaultSleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function eloopError(path: string): Error {
  return Object.assign(new Error(`ELOOP: symbolic link refused, open '${path}'`), {
    code: "ELOOP",
    path,
    syscall: "open",
  });
}

export function createFileGuard(deps: FileGuardDeps = {}): FileGuard {
  const win = osKind(deps.platform) === "win32";
  const doOpen = deps.open ?? open;
  const doLstat = deps.lstat ?? lstat;
  const doChmod = deps.chmodSync ?? chmodSync;
  const doMkdir = deps.mkdirSync ?? mkdirSync;
  const doRename = deps.renameSync ?? renameSync;
  const doRm = deps.rmSync ?? rmSync;
  const doOpenSync = deps.openSync ?? openSync;
  const doWriteSync = deps.writeSync ?? writeSync;
  const doFsync = deps.fsyncSync ?? fsyncSync;
  const doClose = deps.closeSync ?? closeSync;
  const sleepSync = deps.sleepSync ?? defaultSleepSync;
  const noFollow = constants.O_NOFOLLOW ?? 0;

  const openConfined = async (path: string, flags: number, mode?: number): Promise<FileHandle> => {
    if (!win) return doOpen(path, flags | noFollow, mode);
    const exclusive = (flags & constants.O_CREAT) !== 0 && (flags & constants.O_EXCL) !== 0;
    if (exclusive) return doOpen(path, flags, mode);
    const before = await doLstat(path, { bigint: true });
    if (before.isSymbolicLink()) throw eloopError(path);
    const handle = await doOpen(path, flags, mode);
    try {
      const after = await handle.stat({ bigint: true });
      if (after.dev !== before.dev || after.ino !== before.ino) throw eloopError(path);
    } catch (error) {
      await handle.close().catch(() => undefined);
      throw error;
    }
    return handle;
  };

  const secureDirSync = (path: string): void => {
    if (win) {
      doMkdir(path, { recursive: true, mode: 0o700 });
      return;
    }
    doMkdir(path, { recursive: true, mode: 0o700 });
    doChmod(path, 0o700);
  };

  const secureFileSync = (path: string): void => {
    if (!win) doChmod(path, 0o600);
  };

  const renameReplace = (from: string, to: string): void => {
    if (!win) {
      doRename(from, to);
      return;
    }
    for (let attempt = 0; ; attempt += 1) {
      try {
        doRename(from, to);
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        const delay = RETRY_DELAYS_MS[attempt];
        if (delay === undefined || code === undefined || !RETRY_CODES.has(code)) throw error;
        sleepSync(delay);
      }
    }
  };

  const fsyncDir = (dir: string): void => {
    if (win) return;
    try {
      const fd = doOpenSync(dir, "r");
      try {
        doFsync(fd);
      } finally {
        doClose(fd);
      }
    } catch {
      // Best effort: not every file system syncs a directory handle.
    }
  };

  const writeAtomic = (path: string, bytes: Buffer, mode: number): void => {
    const temp = join(
      dirname(path),
      `.${basename(path)}.agent-hub-${process.pid}-${randomBytes(4).toString("hex")}.tmp`,
    );
    const fd = doOpenSync(temp, "wx", mode);
    try {
      let offset = 0;
      while (offset < bytes.length) offset += doWriteSync(fd, bytes, offset);
      doFsync(fd);
    } finally {
      doClose(fd);
    }
    try {
      if (!win) doChmod(temp, mode);
      renameReplace(temp, path);
    } catch (error) {
      doRm(temp, { force: true });
      throw error;
    }
    fsyncDir(dirname(path));
  };

  return {
    openConfined,
    secureDir: async (path) => secureDirSync(path),
    secureDirSync,
    secureFile: async (path) => secureFileSync(path),
    secureFileSync,
    hasLooseMode: (mode) => !win && (mode & 0o077) !== 0,
    renameReplace,
    fsyncDir,
    writeAtomic,
  };
}

/** The guard bound to the running process. */
export const fileGuard: FileGuard = createFileGuard();
