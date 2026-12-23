/**
 * FB-72: the `session_settings` and `session_setting_events` tables. Metadata only (AD-18):
 * effort levels and model ids. The chosen effort is kept because Claude Code forgets it on a
 * resume; the events are the hub's own record of switches, which the transcript does not hold
 * for the effort.
 */
import { EffortLevel } from "@agent-hub/contract";
import type { Db } from "./db.ts";

/** `permissionMode` (FB-110) needs no schema change: the column is plain text. */
export type SettingAxis = "model" | "effort" | "permissionMode";

export interface SettingEventRow {
  id: number;
  sessionId: string;
  at: number;
  axis: SettingAxis;
  from: string | null;
  to: string | null;
  deviceId: string | null;
}

interface RawEvent {
  id: number;
  session_id: string;
  at: number;
  axis: string;
  from_value: string | null;
  to_value: string | null;
  device_id: string | null;
}

/** The effort the user chose for the session, or null (none chosen, or a value no longer valid). */
export function getChosenEffort(db: Db, sessionId: string): EffortLevel | null {
  const row = db
    .prepare("SELECT effort_level FROM session_settings WHERE session_id = ?")
    .get(sessionId) as { effort_level: string | null } | undefined;
  const parsed = EffortLevel.safeParse(row?.effort_level);
  return parsed.success ? parsed.data : null;
}

/** Stores (or, with null, clears) the effort the hub re-applies on every host start. */
export function setChosenEffort(
  db: Db,
  sessionId: string,
  level: EffortLevel | null,
  now: number,
): void {
  db.prepare(
    `INSERT INTO session_settings (session_id, effort_level, updated_at) VALUES (?, ?, ?)
     ON CONFLICT (session_id) DO UPDATE SET effort_level = excluded.effort_level,
       updated_at = excluded.updated_at`,
  ).run(sessionId, level, now);
}

export function insertSettingEvent(db: Db, row: Omit<SettingEventRow, "id">): void {
  db.prepare(
    `INSERT INTO session_setting_events (session_id, at, axis, from_value, to_value, device_id)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(row.sessionId, row.at, row.axis, row.from, row.to, row.deviceId);
}

/** The session's switch records, oldest first. */
export function listSettingEvents(db: Db, sessionId: string): SettingEventRow[] {
  const rows = db
    .prepare(
      `SELECT id, session_id, at, axis, from_value, to_value, device_id
       FROM session_setting_events WHERE session_id = ? ORDER BY at, id`,
    )
    .all(sessionId) as unknown as RawEvent[];
  return rows.map((raw) => ({
    id: raw.id,
    sessionId: raw.session_id,
    at: raw.at,
    axis: raw.axis === "model" || raw.axis === "permissionMode" ? raw.axis : "effort",
    from: raw.from_value,
    to: raw.to_value,
    deviceId: raw.device_id,
  }));
}
