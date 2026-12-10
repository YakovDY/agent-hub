import {
  type Device,
  type DeviceOrigin,
  deviceKindOf,
  type FormFactor,
  type PublicKeyJwk,
  toTime,
} from "@agent-hub/contract";
import type { Db } from "./db.ts";

export interface DeviceRow {
  id: string;
  name: string;
  publicKeyJwk: PublicKeyJwk;
  thumbprint: string;
  createdAt: number;
  lastSeenAt: number | null;
  /** Where it paired (AD-72); default `local`. */
  origin: DeviceOrigin;
  formFactor: FormFactor;
  /** True while a push subscription row exists for the device (AD-75). */
  push: boolean;
}

interface RawDeviceRow {
  id: string;
  name: string;
  public_key_jwk: string;
  key_thumbprint: string;
  created_at: number;
  last_seen_at: number | null;
  origin: DeviceOrigin;
  form_factor: FormFactor;
  has_push: number;
}

/** Every device query selects the row plus whether a push subscription exists. */
const SELECT_DEVICE =
  "SELECT devices.*, EXISTS (SELECT 1 FROM push_subscriptions WHERE push_subscriptions.device_id = devices.id) AS has_push FROM devices";

function fromRaw(raw: RawDeviceRow): DeviceRow {
  return {
    id: raw.id,
    name: raw.name,
    publicKeyJwk: JSON.parse(raw.public_key_jwk) as PublicKeyJwk,
    thumbprint: raw.key_thumbprint,
    createdAt: raw.created_at,
    lastSeenAt: raw.last_seen_at,
    origin: raw.origin,
    formFactor: raw.form_factor,
    push: raw.has_push === 1,
  };
}

/** The wire `Device`; `current` only for the calling device in HTTP responses. */
export function toWireDevice(row: DeviceRow, current: boolean): Device {
  return {
    deviceId: row.id,
    name: row.name,
    createdAt: toTime(row.createdAt),
    lastSeenAt: row.lastSeenAt === null ? null : toTime(row.lastSeenAt),
    current,
    origin: row.origin,
    formFactor: row.formFactor,
    kind: deviceKindOf(row.origin, row.formFactor),
    push: row.push ? "on" : "off",
  };
}

export function insertDevice(db: Db, row: DeviceRow): void {
  db.prepare(
    "INSERT INTO devices (id, name, public_key_jwk, key_thumbprint, created_at, last_seen_at, origin, form_factor) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(
    row.id,
    row.name,
    JSON.stringify(row.publicKeyJwk),
    row.thumbprint,
    row.createdAt,
    row.lastSeenAt,
    row.origin,
    row.formFactor,
  );
}

export function getDevice(db: Db, id: string): DeviceRow | null {
  const raw = db.prepare(`${SELECT_DEVICE} WHERE id = ?`).get(id) as RawDeviceRow | undefined;
  return raw ? fromRaw(raw) : null;
}

export function getDeviceByThumbprint(db: Db, thumbprint: string): DeviceRow | null {
  const raw = db.prepare(`${SELECT_DEVICE} WHERE key_thumbprint = ?`).get(thumbprint) as
    | RawDeviceRow
    | undefined;
  return raw ? fromRaw(raw) : null;
}

/** All devices, oldest first. */
export function listDevices(db: Db): DeviceRow[] {
  return (
    db.prepare(`${SELECT_DEVICE} ORDER BY created_at, id`).all() as unknown as RawDeviceRow[]
  ).map(fromRaw);
}

export function touchDeviceLastSeen(db: Db, id: string, at: number): void {
  db.prepare("UPDATE devices SET last_seen_at = ? WHERE id = ?").run(at, id);
}

/** True when a row was deleted. */
export function deleteDevice(db: Db, id: string): boolean {
  return Number(db.prepare("DELETE FROM devices WHERE id = ?").run(id).changes) > 0;
}

export function countRows(db: Db, table: "devices" | "projects" | "sessions"): number {
  const row = db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number };
  return row.n;
}
