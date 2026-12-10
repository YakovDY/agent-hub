/** Seeds raw `sessions` rows (session discovery arrives with story 4). */
import type { Db } from "../../src/store/db.ts";

export interface SeedSession {
  sessionId: string;
  projectId: string;
  cwd?: string;
  live?: boolean;
  lastActivityAt: number;
  removedAt?: number | null;
}

export function seedSession(db: Db, row: SeedSession): void {
  db.prepare(
    `INSERT INTO sessions (session_id, project_id, cwd, title, origin, state, state_since,
       activity_kind, activity_since, live, holder, removed_at, first_seen_at, last_activity_at,
       updated_at)
     VALUES (?, ?, ?, NULL, 'cli', ?, ?, 'idle', ?, ?, 'none', ?, ?, ?, ?)`,
  ).run(
    row.sessionId,
    row.projectId,
    row.cwd ?? "/nowhere",
    row.live ? "idle" : "asleep",
    row.lastActivityAt,
    row.lastActivityAt,
    row.live ? 1 : 0,
    row.removedAt ?? null,
    row.lastActivityAt,
    row.lastActivityAt,
    row.lastActivityAt,
  );
}

export function sessionIds(db: Db): string[] {
  return (
    db.prepare("SELECT session_id FROM sessions ORDER BY session_id").all() as Array<{
      session_id: string;
    }>
  ).map((row) => row.session_id);
}
