/**
 * The `hosts` table (E02 Data schema): one row per session host the hub started. A row is
 * written at HL1 of a launch (after its session row, for the foreign key) and closed at HL4.
 */
import type { Db } from "./db.ts";

export interface HostRow {
  sessionId: string;
  hostPid: number;
  claudePid: number | null;
  socketPath: string;
  origin: "launch" | "continue";
  startedAt: number;
  endedAt: number | null;
  exitReason: string | null;
}

interface RawHostRow {
  session_id: string;
  host_pid: number;
  claude_pid: number | null;
  socket_path: string;
  origin: string;
  started_at: number;
  ended_at: number | null;
  exit_reason: string | null;
}

/** Records a started host; a later host of the same session replaces the row. */
export function insertHost(db: Db, row: Omit<HostRow, "endedAt" | "exitReason">): void {
  db.prepare(
    `INSERT OR REPLACE INTO hosts (session_id, host_pid, claude_pid, socket_path, origin,
       started_at, ended_at, exit_reason) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)`,
  ).run(row.sessionId, row.hostPid, row.claudePid, row.socketPath, row.origin, row.startedAt);
}

/** Closes the open row of `sessionId`; a row already closed keeps its first end. */
export function endHost(db: Db, sessionId: string, endedAt: number, exitReason: string): void {
  db.prepare(
    "UPDATE hosts SET ended_at = ?, exit_reason = ? WHERE session_id = ? AND ended_at IS NULL",
  ).run(endedAt, exitReason, sessionId);
}

export function getHost(db: Db, sessionId: string): HostRow | null {
  const raw = db.prepare("SELECT * FROM hosts WHERE session_id = ?").get(sessionId) as
    | RawHostRow
    | undefined;
  if (!raw) return null;
  return {
    sessionId: raw.session_id,
    hostPid: raw.host_pid,
    claudePid: raw.claude_pid,
    socketPath: raw.socket_path,
    origin: raw.origin as HostRow["origin"],
    startedAt: raw.started_at,
    endedAt: raw.ended_at,
    exitReason: raw.exit_reason,
  };
}
