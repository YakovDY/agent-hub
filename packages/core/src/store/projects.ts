import {
  DEFAULT_SLEEP_SWEEP_MS,
  PALETTE,
  type Project,
  SLIME_SHAPES,
  type SlimeShape,
  toTime,
} from "@agent-hub/contract";
import type { Db } from "./db.ts";

export interface ProjectRow {
  id: string;
  rootPath: string;
  name: string;
  color: string;
  /** The colour's palette index, or null for a colour outside the palette. */
  paletteIndex: number | null;
  /** FB-18; omitted on insert means active. */
  active?: boolean;
  /** E05 (AD-93); omitted on insert means `dome`. */
  shape?: SlimeShape;
  /** FB-50: relative subfolders whose sessions are never admitted; omitted on insert means none. */
  ignoredFolders?: string[];
  /** FB-50: ms asleep before the auto-sweep; null never; omitted on insert means 24 h. */
  sleepSweepMs?: number | null;
  /** FB-50: omitted on insert means true. */
  groupAsleep?: boolean;
  createdAt: number;
  updatedAt: number;
}

interface RawProjectRow {
  id: string;
  root_path: string;
  name: string;
  color: string;
  palette_index: number | null;
  active: number;
  shape: string;
  ignored_folders: string;
  sleep_sweep_ms: number | null;
  group_asleep: number;
  created_at: number;
  updated_at: number;
}

/** A stored list that is not a JSON array of strings reads as none. */
function foldersOf(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

/** A stored value outside the enum is read as `dome`. */
function shapeOf(raw: string): SlimeShape {
  return (SLIME_SHAPES as readonly string[]).includes(raw) ? (raw as SlimeShape) : "dome";
}

function fromRaw(raw: RawProjectRow): ProjectRow {
  return {
    id: raw.id,
    rootPath: raw.root_path,
    name: raw.name,
    color: raw.color,
    paletteIndex: raw.palette_index,
    active: raw.active !== 0,
    shape: shapeOf(raw.shape),
    ignoredFolders: foldersOf(raw.ignored_folders),
    sleepSweepMs: raw.sleep_sweep_ms,
    groupAsleep: raw.group_asleep !== 0,
    createdAt: raw.created_at,
    updatedAt: raw.updated_at,
  };
}

export function toWireProject(row: ProjectRow): Project {
  return {
    projectId: row.id,
    name: row.name,
    rootPath: row.rootPath,
    color: row.color,
    active: row.active !== false,
    shape: row.shape ?? "dome",
    ignoredFolders: row.ignoredFolders ?? [],
    sleepSweepMs: row.sleepSweepMs === undefined ? DEFAULT_SLEEP_SWEEP_MS : row.sleepSweepMs,
    groupAsleep: row.groupAsleep !== false,
    createdAt: toTime(row.createdAt),
    updatedAt: toTime(row.updatedAt),
  };
}

export function insertProject(db: Db, row: ProjectRow): void {
  db.prepare(
    "INSERT INTO projects (id, root_path, name, color, palette_index, active, shape, ignored_folders, sleep_sweep_ms, group_asleep, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(
    row.id,
    row.rootPath,
    row.name,
    row.color,
    row.paletteIndex,
    row.active === false ? 0 : 1,
    row.shape ?? "dome",
    JSON.stringify(row.ignoredFolders ?? []),
    row.sleepSweepMs === undefined ? DEFAULT_SLEEP_SWEEP_MS : row.sleepSweepMs,
    row.groupAsleep === false ? 0 : 1,
    row.createdAt,
    row.updatedAt,
  );
}

export function getProject(db: Db, id: string): ProjectRow | null {
  const raw = db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as
    | RawProjectRow
    | undefined;
  return raw ? fromRaw(raw) : null;
}

/** All projects, oldest first. */
export function listProjects(db: Db): ProjectRow[] {
  return (
    db.prepare("SELECT * FROM projects ORDER BY created_at, id").all() as unknown as RawProjectRow[]
  ).map(fromRaw);
}

/** Writes name, colour, palette index, shape, FB-50 settings and `updatedAt` of an existing project. */
export function updateProject(db: Db, row: ProjectRow): void {
  db.prepare(
    "UPDATE projects SET name = ?, color = ?, palette_index = ?, shape = ?, ignored_folders = ?, sleep_sweep_ms = ?, group_asleep = ?, updated_at = ? WHERE id = ?",
  ).run(
    row.name,
    row.color,
    row.paletteIndex,
    row.shape ?? "dome",
    JSON.stringify(row.ignoredFolders ?? []),
    row.sleepSweepMs === undefined ? DEFAULT_SLEEP_SWEEP_MS : row.sleepSweepMs,
    row.groupAsleep === false ? 0 : 1,
    row.updatedAt,
    row.id,
  );
}

/** Sets the FB-18 active flag and `updatedAt` of an existing project. */
export function setProjectActive(db: Db, id: string, active: boolean, updatedAt: number): void {
  db.prepare("UPDATE projects SET active = ?, updated_at = ? WHERE id = ?").run(
    active ? 1 : 0,
    updatedAt,
    id,
  );
}

/** FB-95: when the user trusted the project's folder through the hub, or null. */
export function folderTrustedAt(db: Db, id: string): number | null {
  const row = db.prepare("SELECT folder_trusted_at AS at FROM projects WHERE id = ?").get(id) as
    | { at: number | null }
    | undefined;
  return row?.at ?? null;
}

/** FB-95: keeps the user's answer (the first time stays). */
export function markFolderTrusted(db: Db, id: string, at: number): void {
  db.prepare(
    "UPDATE projects SET folder_trusted_at = COALESCE(folder_trusted_at, ?) WHERE id = ?",
  ).run(at, id);
}

/** FB-95: the project has a stored session; removed ones count. */
export function projectHasSessions(db: Db, id: string): boolean {
  return db.prepare("SELECT 1 FROM sessions WHERE project_id = ? LIMIT 1").get(id) !== undefined;
}

/** FB-95: no trust question for this project (trusted through the hub, or it has sessions). */
export function folderTrustKnown(db: Db, id: string): boolean {
  return folderTrustedAt(db, id) !== null || projectHasSessions(db, id);
}

/** Deletes the project; its `sessions` rows go with it (ON DELETE CASCADE). */
export function deleteProject(db: Db, id: string): boolean {
  return Number(db.prepare("DELETE FROM projects WHERE id = ?").run(id).changes) > 0;
}

/** Projects per palette index, `PALETTE.length` entries. */
export function paletteUsage(db: Db): number[] {
  const usage = PALETTE.map(() => 0);
  const rows = db
    .prepare(
      "SELECT palette_index AS i, count(*) AS n FROM projects WHERE palette_index IS NOT NULL GROUP BY palette_index",
    )
    .all() as Array<{ i: number; n: number }>;
  for (const { i, n } of rows) {
    if (i >= 0 && i < usage.length) usage[i] = n;
  }
  return usage;
}

/**
 * Session ids of the project's roster (AD-26): not removed, and live or active since
 * `cutoff`. Newest activity first.
 */
export function rosterSessionIds(db: Db, projectId: string, cutoff: number): string[] {
  const rows = db
    .prepare(
      "SELECT session_id FROM sessions WHERE project_id = ? AND removed_at IS NULL AND (live = 1 OR last_activity_at >= ?) ORDER BY last_activity_at DESC, session_id",
    )
    .all(projectId, cutoff) as Array<{ session_id: string }>;
  return rows.map((row) => row.session_id);
}
