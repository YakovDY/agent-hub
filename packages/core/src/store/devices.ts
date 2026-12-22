import {
  type Device,
  type DeviceOrigin,
  DeviceRight,
  type DeviceRole,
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
  /** FB-83 (AD-121); absent on insert means `person`. */
  role?: DeviceRole;
  /** FB-104: granted by this computer's user; absent on insert means none. */
  rights?: readonly DeviceRight[];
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
  role: string;
  rights: string;
}

/** Only the rights this version knows count. */
function parseRights(text: string): DeviceRight[] {
  return text.split(" ").flatMap((word) => {
    const right = DeviceRight.safeParse(word);
    return right.success ? [right.data] : [];
  });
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
    // Anything but the two known roles gets the lesser one.
    role: raw.role === "person" ? "person" : "core",
    rights: parseRights(raw.rights),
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
    ...(row.role === "core" ? { role: "core" as const } : {}),
    ...(row.role === "core" && row.rights?.length ? { rights: [...row.rights] } : {}),
  };
}

export function insertDevice(db: Db, row: DeviceRow): void {
  db.prepare(
    "INSERT INTO devices (id, name, public_key_jwk, key_thumbprint, created_at, last_seen_at, origin, form_factor, role, rights) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(
    row.id,
    row.name,
    JSON.stringify(row.publicKeyJwk),
    row.thumbprint,
    row.createdAt,
    row.lastSeenAt,
    row.origin,
    row.formFactor,
    row.role ?? "person",
    (row.rights ?? []).join(" "),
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

/** The device's role, or null when it is not paired (FB-83; read on every request). */
export function deviceRole(db: Db, id: string): DeviceRole | null {
  const raw = db.prepare("SELECT role FROM devices WHERE id = ?").get(id) as
    | { role: string }
    | undefined;
  if (!raw) return null;
  return raw.role === "person" ? "person" : "core";
}

/** Whether the device has this right now (FB-104; read on every request). */
export function hasDeviceRight(db: Db, id: string, right: DeviceRight): boolean {
  const raw = db.prepare("SELECT rights FROM devices WHERE id = ?").get(id) as
    | { rights: string }
    | undefined;
  return raw !== undefined && parseRights(raw.rights).includes(right);
}

/** Replaces the rights of a device. */
export function setDeviceRights(db: Db, id: string, rights: readonly DeviceRight[]): void {
  db.prepare("UPDATE devices SET rights = ? WHERE id = ?").run([...new Set(rights)].join(" "), id);
}

/** Whether a person ever has a device here who could confirm a pair request (FB-99). */
export function hasPersonDevice(db: Db): boolean {
  return db.prepare("SELECT 1 AS x FROM devices WHERE role = 'person' LIMIT 1").get() !== undefined;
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
