/**
 * Atomic file edits for the installer (story 1.6, criterion 4): read with stat, write a temp
 * file in the same directory, fsync, rename, keep the file mode (0600 for a new file). When
 * the file's mtime or bytes changed between the read and the rename, the edit is redone, up
 * to 3 attempts, then it fails with nothing changed. A symlink is edited at its target and
 * the link itself stays.
 */
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

export interface FileState {
  /** The path the bytes live at: the input path, or its final symlink target. */
  target: string;
  /** True when the input path is a symlink. */
  viaLink: boolean;
  bytes: Buffer | null;
  mtimeMs: number | null;
  /** Permission bits, or null when the file is absent. */
  mode: number | null;
}

function errnoCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code;
}

/** Follows symlinks (up to 32 hops) to the final path, which need not exist. */
export function resolveTarget(path: string): { target: string; viaLink: boolean } {
  let current = resolve(path);
  let viaLink = false;
  for (let hop = 0; hop < 32; hop += 1) {
    let isLink: boolean;
    try {
      isLink = lstatSync(current).isSymbolicLink();
    } catch (error) {
      if (errnoCode(error) === "ENOENT") return { target: current, viaLink };
      throw error;
    }
    if (!isLink) return { target: current, viaLink };
    viaLink = true;
    current = resolve(dirname(current), readlinkSync(current));
  }
  throw new Error(`${path}: too many symlinks`);
}

export function readState(path: string): FileState {
  const { target, viaLink } = resolveTarget(path);
  try {
    const stat = statSync(target);
    return {
      target,
      viaLink,
      bytes: readFileSync(target),
      mtimeMs: stat.mtimeMs,
      mode: stat.mode & 0o7777,
    };
  } catch (error) {
    if (errnoCode(error) !== "ENOENT") throw error;
    return { target, viaLink, bytes: null, mtimeMs: null, mode: null };
  }
}

function sameState(a: FileState, b: FileState): boolean {
  if (a.target !== b.target || a.mtimeMs !== b.mtimeMs) return false;
  if (a.bytes === null || b.bytes === null) return a.bytes === b.bytes;
  return a.bytes.equals(b.bytes);
}

/** Writes `bytes` to a new temp file next to `target`, fsynced, with `mode`; returns its path. */
function writeTemp(target: string, bytes: Buffer, mode: number): string {
  const temp = join(
    dirname(target),
    `.${basename(target)}.agent-hub-${process.pid}-${randomBytes(4).toString("hex")}.tmp`,
  );
  const fd = openSync(temp, "wx", mode);
  try {
    let offset = 0;
    while (offset < bytes.length) offset += writeSync(fd, bytes, offset);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  chmodSync(temp, mode);
  return temp;
}

function fsyncDir(dir: string): void {
  try {
    const fd = openSync(dir, "r");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch {
    // Best effort: not every file system syncs a directory handle.
  }
}

/** Writes `bytes` to `path` atomically (no concurrency check); a symlink is written at its target. */
export function writeAtomic(path: string, bytes: Buffer, mode: number): void {
  const { target } = resolveTarget(path);
  const temp = writeTemp(target, bytes, mode);
  try {
    renameSync(temp, target);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
  fsyncDir(dirname(target));
}

/** What an edit wants: new bytes, deletion of the file, or no change. */
export type EditResult = { write: Buffer } | { delete: true } | null;

export class ConcurrentEditError extends Error {
  constructor(path: string, attempts: number) {
    super(`${path} kept changing while it was edited (${attempts} attempts); nothing was changed`);
    this.name = "ConcurrentEditError";
  }
}

export interface EditOutcome {
  /** The state the successful attempt read. */
  before: FileState;
  result: EditResult;
}

export interface EditOptions {
  attempts?: number;
  /** Tests: runs after the temp file is written, just before the change check and rename. */
  beforeCommit?: (attempt: number) => void;
}

/**
 * Reads `path`, asks `edit` for the change, and commits it only if the file is unchanged
 * since the read (same target, mtime and bytes); otherwise redoes the edit. `edit` runs once
 * per attempt and may have side effects that the next attempt overwrites.
 */
export function editAtomically(
  path: string,
  edit: (before: FileState) => EditResult,
  options: EditOptions = {},
): EditOutcome {
  const attempts = options.attempts ?? 3;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const before = readState(path);
    const result = edit(before);
    if (result === null) return { before, result };
    let temp: string | null = null;
    try {
      if ("write" in result) {
        temp = writeTemp(before.target, result.write, before.mode ?? 0o600);
      }
      options.beforeCommit?.(attempt);
      if (!sameState(before, readState(path))) continue;
      if (temp !== null) {
        renameSync(temp, before.target);
        temp = null;
      } else if (before.bytes !== null) {
        unlinkSync(before.target);
      }
      fsyncDir(dirname(before.target));
      return { before, result };
    } finally {
      if (temp !== null) rmSync(temp, { force: true });
    }
  }
  throw new ConcurrentEditError(path, attempts);
}
