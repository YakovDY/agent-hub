/**
 * FB-64: `<state dir>/update.json` (0600), shared by the core (state, checks) and the detached
 * `agent-hub update-run` process (the switch). A file and not the database, because a failed
 * update puts the older database back. Unknown or broken content reads as an empty record.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type FileGuard, fileGuard } from "./fs.ts";
import { identify } from "./lifecycle.ts";

/** The steps of a run in order; the record is written before the step's work begins. */
export const UPDATE_STEPS = [
  "prepare",
  "stop",
  "backup",
  "switch",
  "settings",
  "start",
  "watch",
  "return",
] as const;
export type UpdateStep = (typeof UPDATE_STEPS)[number];

export interface UpdateRun {
  kind: "update" | "rollback";
  from: string;
  to: string;
  step: UpdateStep;
  /** The process doing it and its start time (a pid may be reused). */
  pid: number;
  pidStartedAt: string | null;
  startedAt: string;
  acceptSettings: boolean;
  /** The database copy made for this run, and the schema version it holds. */
  backup: { path: string; schema: number } | null;
  /** The devices of the older store this run put in place (a rollback); absent before that. */
  restored?: string[];
  /** FB-107: this run put an older store back without being able to read the newer one. */
  devicesUnchecked?: true;
}

/**
 * True while the process that wrote the run is alive. A pid that was reused (another start time)
 * is not it; when the start time was not recorded or cannot be read, a live pid counts as alive
 * (a run is never taken over from a process that may still be working), unless the record is
 * over an hour old.
 */
export async function isRunAlive(
  run: Pick<UpdateRun, "pid" | "pidStartedAt"> & { startedAt?: string },
  identifyProcess: typeof identify = identify,
): Promise<boolean> {
  const state = await identifyProcess({ pid: run.pid, startTime: run.pidStartedAt });
  // No start time was recorded and the run began over an hour ago: a reused pid, not the run.
  const began = run.startedAt === undefined ? Number.NaN : Date.parse(run.startedAt);
  if (state === "unknown" && !run.pidStartedAt && Date.now() - began > 3_600_000) return false;
  return state === "same" || state === "unknown";
}

/** Every code a run, a download or a store step can write as a `reason` or an update error. */
export const UPDATE_REASONS = [
  // update-run.ts
  "update_busy",
  "interrupted",
  "space",
  "files",
  "node",
  "prepare",
  "service_unavailable",
  "migration",
  "stop",
  "backup",
  "switch",
  "settings",
  "start",
  "health",
  "unstable",
  "providers",
  "return",
  // update-fetch.ts
  "network",
  "not_found",
  "manifest",
  "signature",
  "platform",
  "size",
  "hash",
  "unpack",
  // npm-package.ts (FB-105); `update-run` never writes these, the page of 0.3.x has no words
  "npm_network",
  "npm_not_found",
  "npm_hash",
  // update-store.ts
  "copy",
  "copy_timeout",
  "restore",
] as const;
export type UpdateReason = (typeof UPDATE_REASONS)[number];

export interface UpdateResult {
  at: string;
  kind: "update" | "rollback";
  from: string;
  to: string;
  result: "ok" | "failed" | "rolled_back";
  /** A code (`migration`, `start`, `return`, …); null when ok. */
  reason: string | null;
  /**
   * Set when the way back could not put the older version's hook and settings entries back: the
   * hub runs, but those entries are the newer version's, and `run` is what to do by hand.
   */
  settings?: { failed: true; run: string } | null;
  /** FB-112, `service_unavailable`: what the service manager says is wrong, and the way out. */
  hint?: string;
  /** FB-112: a killed run was closed with nothing stopped, and this is the version that runs. */
  running?: string;
  /**
   * FB-107: the run put an older database back and could not read the newer one, so devices
   * removed or limited since that copy may have their access again; the user checks the list.
   */
  devicesUnchecked?: true;
}

export interface UpdateFile {
  schema: 1;
  /** Set while a run is going on, or when it was killed on the way. */
  run: UpdateRun | null;
  last: UpdateResult | null;
  /** The database copies of the last updates, newest first: what a rollback can restore. */
  backups: { version: string; path: string; schema: number; at: string }[];
  /** The last check that got an answer. */
  checkedAt: string | null;
}

export const EMPTY_UPDATE_FILE: UpdateFile = Object.freeze({
  schema: 1,
  run: null,
  last: null,
  backups: [],
  checkedAt: null,
});

export function updateFilePath(stateDir: string): string {
  return join(stateDir, "update.json");
}

/** Pauses before another try when the file is there but cannot be read (Windows, mid-replace). */
const READ_RETRY_MS = [10, 20, 40, 80, 160];
const HELD_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);

function readText(path: string, read: (path: string) => string): string {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return read(path);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      const delay = READ_RETRY_MS[attempt];
      if (!HELD_CODES.has(code) || delay === undefined) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
    }
  }
}

export function readUpdateFile(
  stateDir: string,
  read: (path: string) => string = (path) => readFileSync(path, "utf8"),
): UpdateFile {
  try {
    const raw = JSON.parse(readText(updateFilePath(stateDir), read)) as Partial<UpdateFile>;
    if (raw === null || typeof raw !== "object" || raw.schema !== 1) return EMPTY_UPDATE_FILE;
    return {
      schema: 1,
      run: raw.run ?? null,
      last: raw.last ?? null,
      backups: Array.isArray(raw.backups) ? raw.backups : [],
      checkedAt: typeof raw.checkedAt === "string" ? raw.checkedAt : null,
    };
  } catch {
    return EMPTY_UPDATE_FILE;
  }
}

/**
 * Writes the record: a temp file beside it, fsync, one rename; 0600, and on Windows the access
 * list of the other secret-adjacent state files, set on the temp file. The record itself is never
 * opened for writing: others read it all the time, and setting a list takes about a second, in
 * which an emptied record would look like "no run". Throws when it cannot write; the caller
 * decides whether that stops a run.
 */
export function writeUpdateFile(
  stateDir: string,
  file: UpdateFile,
  guard: Pick<FileGuard, "writeAtomic"> = fileGuard,
): void {
  const bytes = Buffer.from(`${JSON.stringify(file, null, 2)}\n`, "utf8");
  guard.writeAtomic(updateFilePath(stateDir), bytes, 0o600);
}

/** Reads, lets `change` edit a copy, writes it back, and returns what was written. */
export function editUpdateFile(
  stateDir: string,
  change: (file: UpdateFile) => UpdateFile,
  guard?: Pick<FileGuard, "writeAtomic">,
): UpdateFile {
  const next = change(structuredClone(readUpdateFile(stateDir)) as UpdateFile);
  writeUpdateFile(stateDir, next, guard);
  return next;
}
