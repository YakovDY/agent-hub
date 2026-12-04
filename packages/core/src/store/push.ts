/** `push_subscriptions` (AD-75): one Web Push subscription per device. */
import type { Db } from "./db.ts";

export interface PushRow {
  deviceId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  createdAt: number;
  lastOkAt: number | null;
  failures: number;
  /** Time of the first failure of the current run of failures; null after a success. */
  failingSince: number | null;
}

interface RawPushRow {
  device_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  created_at: number;
  last_ok_at: number | null;
  failures: number;
  failing_since: number | null;
}

function fromRaw(raw: RawPushRow): PushRow {
  return {
    deviceId: raw.device_id,
    endpoint: raw.endpoint,
    p256dh: raw.p256dh,
    auth: raw.auth,
    createdAt: raw.created_at,
    lastOkAt: raw.last_ok_at,
    failures: raw.failures,
    failingSince: raw.failing_since,
  };
}

/**
 * Stores `row` for its device (replacing any previous row). A browser holds one subscription,
 * so the same endpoint on another device moves to this one; the ids of devices that lost their
 * row (the previous holder) are returned.
 */
export function upsertPush(db: Db, row: PushRow): string[] {
  const holders = (
    db
      .prepare("SELECT device_id FROM push_subscriptions WHERE endpoint = ? AND device_id <> ?")
      .all(row.endpoint, row.deviceId) as Array<{ device_id: string }>
  ).map((holder) => holder.device_id);
  db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ? AND device_id <> ?").run(
    row.endpoint,
    row.deviceId,
  );
  db.prepare(
    `INSERT INTO push_subscriptions (device_id, endpoint, p256dh, auth, created_at, last_ok_at, failures, failing_since)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(device_id) DO UPDATE SET endpoint = excluded.endpoint, p256dh = excluded.p256dh,
       auth = excluded.auth, created_at = excluded.created_at, last_ok_at = excluded.last_ok_at,
       failures = excluded.failures, failing_since = excluded.failing_since`,
  ).run(
    row.deviceId,
    row.endpoint,
    row.p256dh,
    row.auth,
    row.createdAt,
    row.lastOkAt,
    row.failures,
    row.failingSince,
  );
  return holders;
}

export function getPush(db: Db, deviceId: string): PushRow | null {
  const raw = db.prepare("SELECT * FROM push_subscriptions WHERE device_id = ?").get(deviceId) as
    | RawPushRow
    | undefined;
  return raw ? fromRaw(raw) : null;
}

export function listPush(db: Db): PushRow[] {
  return (
    db
      .prepare("SELECT * FROM push_subscriptions ORDER BY created_at, device_id")
      .all() as unknown as RawPushRow[]
  ).map(fromRaw);
}

/** True when a row was deleted. With `endpoint`, only the row still holding that endpoint. */
export function deletePush(db: Db, deviceId: string, endpoint?: string): boolean {
  const result =
    endpoint === undefined
      ? db.prepare("DELETE FROM push_subscriptions WHERE device_id = ?").run(deviceId)
      : db
          .prepare("DELETE FROM push_subscriptions WHERE device_id = ? AND endpoint = ?")
          .run(deviceId, endpoint);
  return Number(result.changes) > 0;
}

/** Drops every subscription; returns the device ids that had one. */
export function deleteAllPush(db: Db): string[] {
  const ids = (
    db.prepare("SELECT device_id FROM push_subscriptions").all() as Array<{ device_id: string }>
  ).map((row) => row.device_id);
  db.prepare("DELETE FROM push_subscriptions").run();
  return ids;
}

/** Only the row still holding `endpoint` changes: a late answer never touches a newer one. */
export function recordPushOk(db: Db, deviceId: string, endpoint: string, at: number): void {
  db.prepare(
    "UPDATE push_subscriptions SET failures = 0, failing_since = NULL, last_ok_at = ? WHERE device_id = ? AND endpoint = ?",
  ).run(at, deviceId, endpoint);
}

export function recordPushFailure(db: Db, deviceId: string, endpoint: string, at: number): void {
  db.prepare(
    "UPDATE push_subscriptions SET failures = failures + 1, failing_since = COALESCE(failing_since, ?) WHERE device_id = ? AND endpoint = ?",
  ).run(at, deviceId, endpoint);
}

/** Subscriptions whose run of failures began at or before `before` (doctor: a day of failures). */
export function countFailingSince(db: Db, before: number): number {
  const row = db
    .prepare(
      "SELECT count(*) AS n FROM push_subscriptions WHERE failing_since IS NOT NULL AND failing_since <= ?",
    )
    .get(before) as { n: number };
  return row.n;
}

export function countPush(db: Db): number {
  return (db.prepare("SELECT count(*) AS n FROM push_subscriptions").get() as { n: number }).n;
}
