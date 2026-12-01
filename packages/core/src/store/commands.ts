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

/** Records a result; replaces a row older than 24 h that retention has not removed yet. */
export function insertCommand(db: Db, command: StoredCommand): void {
  db.prepare(
    "INSERT OR REPLACE INTO commands (command_id, name, body_hash, http_status, response_json, device_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(
    command.commandId,
    command.name,
    command.bodyHash,
    command.httpStatus,
    JSON.stringify(command.response),
    command.deviceId,
    command.createdAt,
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
