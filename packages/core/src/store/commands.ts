import type { Db } from "./db.ts";

/** Command results are replayed for this long (and retention deletes older rows). */
export const COMMAND_KEEP_MS = 24 * 60 * 60_000;

export interface StoredCommand {
  commandId: string;
  name: string;
  bodyHash: string;
  httpStatus: number;
  response: unknown;
  deviceId: string | null;
  createdAt: number;
}

interface RawCommandRow {
  command_id: string;
  name: string;
  body_hash: string;
  http_status: number;
  response_json: string;
  device_id: string | null;
  created_at: number;
}

/** The stored result of `commandId`, if it was recorded within the last 24 h. */
export function findCommand(db: Db, commandId: string, now: number): StoredCommand | null {
  const raw = db
    .prepare("SELECT * FROM commands WHERE command_id = ? AND created_at > ?")
    .get(commandId, now - COMMAND_KEEP_MS) as RawCommandRow | undefined;
  if (!raw) return null;
  return {
    commandId: raw.command_id,
    name: raw.name,
    bodyHash: raw.body_hash,
    httpStatus: raw.http_status,
    response: JSON.parse(raw.response_json),
    deviceId: raw.device_id,
    createdAt: raw.created_at,
  };
}

/**
 * FB-115: a command answer as it is stored. The `result.session` of an answer (launch, continue,
 * setModel, setPermissionMode) is the wire session, whose `suggestion` is text of the
 * conversation and stays out of the database; the live answer keeps it.
 */
function storable(response: unknown): unknown {
  const body = response as { result?: { session?: unknown } } | null;
  const session = body?.result?.session;
  if (session === null || typeof session !== "object" || !("suggestion" in session)) {
    return response;
  }
  const { suggestion: _, ...rest } = session;
  return { ...body, result: { ...body?.result, session: rest } };
}

/** Records a result; replaces a row older than 24 h that retention has not removed yet. */
export function insertCommand(db: Db, command: StoredCommand): void {
  db.prepare(
    "INSERT OR REPLACE INTO commands (command_id, name, body_hash, http_status, response_json, device_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(
    command.commandId,
    command.name,
    command.bodyHash,
    command.httpStatus,
    JSON.stringify(storable(command.response)),
    command.deviceId,
    command.createdAt,
  );
}

/** What is known of a command before (or instead of) its result. */
export interface CommandStart {
  commandId: string;
  /** Null on a `closed` row. */
  name: string | null;
  bodyHash: string | null;
  deviceId: string | null;
  /** FB-83: the other computer the command was for; null: this one. */
  machine: string | null;
  state: "started" | "closed";
  createdAt: number;
}

interface RawStartRow {
  command_id: string;
  name: string | null;
  body_hash: string | null;
  device_id: string | null;
  machine: string | null;
  state: "started" | "closed";
  created_at: number;
}

/** The start or `closed` record of `commandId`, if written within the last 24 h. */
export function findCommandStart(db: Db, commandId: string, now: number): CommandStart | null {
  const raw = db
    .prepare("SELECT * FROM command_starts WHERE command_id = ? AND created_at > ?")
    .get(commandId, now - COMMAND_KEEP_MS) as RawStartRow | undefined;
  if (!raw) return null;
  return {
    commandId: raw.command_id,
    name: raw.name,
    bodyHash: raw.body_hash,
    deviceId: raw.device_id,
    machine: raw.machine,
    state: raw.state,
    createdAt: raw.created_at,
  };
}

/** Records a start or a closed id; replaces an expired row retention has not removed yet. */
export function insertCommandStart(db: Db, start: CommandStart): void {
  db.prepare(
    "INSERT OR REPLACE INTO command_starts (command_id, name, body_hash, device_id, machine, state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(
    start.commandId,
    start.name,
    start.bodyHash,
    start.deviceId,
    start.machine,
    start.state,
    start.createdAt,
  );
}

/** Runs `fn` inside `BEGIN IMMEDIATE … COMMIT`, rolling back on any throw. */
export function inTransaction<T>(db: Db, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/**
 * As `inTransaction`, and the commit is on the disk when it returns. The store's usual
 * `synchronous = NORMAL` may lose the last commits when the computer loses power.
 */
export function inDurableTransaction<T>(db: Db, fn: () => T): T {
  db.exec("PRAGMA synchronous = FULL");
  try {
    return inTransaction(db, fn);
  } finally {
    db.exec("PRAGMA synchronous = NORMAL");
  }
}
