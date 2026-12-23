/**
 * The `uploads` table (FB-62): one metadata row per uploaded file (AD-18: never the bytes, and
 * the safe name is the only name kept). `session_id` is NULL while the file is staged. A row
 * stays after the file is deleted (`deleted_at`) for the audit and goes after 7 days (retention).
 */
import type { UploadKind } from "@agent-hub/contract";
import type { Db } from "./db.ts";

export interface UploadRow {
  /** `upl_` + ULID. */
  id: string;
  sessionId: string | null;
  deviceId: string;
  safeName: string;
  kind: UploadKind;
  mime: string;
  bytes: number;
  createdAt: number;
  expiresAt: number;
  sentAt: number | null;
  messageId: string | null;
  deletedAt: number | null;
}

interface RawUploadRow {
  id: string;
  session_id: string | null;
  device_id: string;
  safe_name: string;
  kind: string;
  mime: string;
  bytes: number;
  created_at: number;
  expires_at: number;
  sent_at: number | null;
  message_id: string | null;
  deleted_at: number | null;
}

export function insertUpload(db: Db, row: UploadRow): void {
  db.prepare(
    `INSERT INTO uploads (id, session_id, device_id, safe_name, kind, mime, bytes, created_at,
       expires_at, sent_at, message_id, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    row.id,
    row.sessionId,
    row.deviceId,
    row.safeName,
    row.kind,
    row.mime,
    row.bytes,
    row.createdAt,
    row.expiresAt,
    row.sentAt,
    row.messageId,
    row.deletedAt,
  );
}

export function getUpload(db: Db, id: string): UploadRow | null {
  const raw = db.prepare("SELECT * FROM uploads WHERE id = ?").get(id) as RawUploadRow | undefined;
  return raw ? fromRaw(raw) : null;
}

/** Every row of a session, deleted ones included (FB-94: the chips of its conversation). */
export function listSessionUploads(db: Db, sessionId: string): UploadRow[] {
  const rows = db
    .prepare("SELECT * FROM uploads WHERE session_id = ?")
    .all(sessionId) as unknown as RawUploadRow[];
  return rows.map(fromRaw);
}

/** Rows whose file the hub still keeps (not deleted), oldest first. */
export function liveUploads(db: Db): UploadRow[] {
  const rows = db
    .prepare("SELECT * FROM uploads WHERE deleted_at IS NULL ORDER BY created_at, id")
    .all() as unknown as RawUploadRow[];
  return rows.map(fromRaw);
}

/** Rows deleted but whose file might still lie on disk (a crash between the two steps). */
export function deletedUploadIds(db: Db): Set<string> {
  const rows = db.prepare("SELECT id FROM uploads WHERE deleted_at IS NOT NULL").all() as Array<{
    id: string;
  }>;
  return new Set(rows.map((row) => row.id));
}

/** Bytes of the files the hub keeps (the quota's numerator). */
export function liveUploadBytes(db: Db): number {
  const row = db
    .prepare("SELECT COALESCE(SUM(bytes), 0) AS n FROM uploads WHERE deleted_at IS NULL")
    .get() as { n: number } | undefined;
  return Number(row?.n ?? 0);
}

/** Marks the row deleted; false when it was already (or is unknown). */
export function markUploadDeleted(db: Db, id: string, at: number): boolean {
  const result = db
    .prepare("UPDATE uploads SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL")
    .run(at, id);
  return Number(result.changes) > 0;
}

/** Binds a staged upload to its session; false when it is not staged (or deleted). */
export function bindUploadSession(db: Db, id: string, sessionId: string): boolean {
  const result = db
    .prepare(
      "UPDATE uploads SET session_id = ? WHERE id = ? AND session_id IS NULL AND deleted_at IS NULL",
    )
    .run(sessionId, id);
  return Number(result.changes) > 0;
}

/** Undoes a bind of a launch that failed: the upload is staged again (false when sent). */
export function unbindUploadSession(db: Db, id: string, sessionId: string): boolean {
  const result = db
    .prepare(
      "UPDATE uploads SET session_id = NULL WHERE id = ? AND session_id = ? AND sent_at IS NULL AND deleted_at IS NULL",
    )
    .run(id, sessionId);
  return Number(result.changes) > 0;
}

/** Records the message that carried the upload (S2); false when it was sent already. */
export function markUploadSent(db: Db, id: string, messageId: string, at: number): boolean {
  const result = db
    .prepare(
      "UPDATE uploads SET sent_at = ?, message_id = ? WHERE id = ? AND sent_at IS NULL AND deleted_at IS NULL",
    )
    .run(at, messageId, id);
  return Number(result.changes) > 0;
}

function fromRaw(raw: RawUploadRow): UploadRow {
  return {
    id: raw.id,
    sessionId: raw.session_id,
    deviceId: raw.device_id,
    safeName: raw.safe_name,
    kind: raw.kind as UploadKind,
    mime: raw.mime,
    bytes: Number(raw.bytes),
    createdAt: Number(raw.created_at),
    expiresAt: Number(raw.expires_at),
    sentAt: raw.sent_at === null ? null : Number(raw.sent_at),
    messageId: raw.message_id,
    deletedAt: raw.deleted_at === null ? null : Number(raw.deleted_at),
  };
}
