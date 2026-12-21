/**
 * FB-64: `<state dir>/update.json` (0600), shared by the core (state, checks) and the detached
 * `agent-hub update-run` process (the switch). A file and not the database, because a failed
 * update puts the older database back. Unknown or broken content reads as an empty record.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type FileGuard, fileGuard } from "./fs.ts";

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
  pidStartedAt: number | null;
  startedAt: string;
  acceptSettings: boolean;
  /** The database copy made for this run, and the schema version it holds. */
  backup: { path: string; schema: number } | null;
}

export interface UpdateResult {
  at: string;
  kind: "update" | "rollback";
  from: string;
  to: string;
  result: "ok" | "failed" | "rolled_back";
  /** A code (`migration`, `start`, `return`, …); null when ok. */
  reason: string | null;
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

export function readUpdateFile(stateDir: string): UpdateFile {
  try {
    const raw = JSON.parse(readFileSync(updateFilePath(stateDir), "utf8")) as Partial<UpdateFile>;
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
 * list of the other secret-adjacent state files (the file guard does both). Throws when it
 * cannot write; the caller decides whether that stops a run.
 */
export function writeUpdateFile(
  stateDir: string,
  file: UpdateFile,
  guard: Pick<FileGuard, "writeAtomic" | "prepareSecretSync"> = fileGuard,
): void {
  const path = updateFilePath(stateDir);
  guard.prepareSecretSync(path);
  guard.writeAtomic(path, Buffer.from(`${JSON.stringify(file, null, 2)}\n`, "utf8"), 0o600);
}

/** Reads, lets `change` edit a copy, writes it back, and returns what was written. */
export function editUpdateFile(
  stateDir: string,
  change: (file: UpdateFile) => UpdateFile,
  guard?: Pick<FileGuard, "writeAtomic" | "prepareSecretSync">,
): UpdateFile {
  const next = change(structuredClone(readUpdateFile(stateDir)) as UpdateFile);
  writeUpdateFile(stateDir, next, guard);
  return next;
}
