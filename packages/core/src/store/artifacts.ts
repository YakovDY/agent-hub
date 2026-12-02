/**
 * The `artifacts` table (E02 Data schema, AD-45): one index row per `share_artifact` call the
 * hook ingress admitted. Metadata only (AD-18): never file bytes. `tool_use_id` is unique, so a
 * repeated `PostToolUse` of the same call inserts nothing. Rows follow their session (cascade).
 */
import type { ArtifactState } from "@agent-hub/contract";
import type { Db } from "./db.ts";

export interface ArtifactRow {
  id: string;
  sessionId: string;
  projectId: string;
  toolUseId: string;
  /** realpath at share time. */
  path: string;
  relPath: string;
  title: string;
  note: string | null;
  /** Bare media type (`text/markdown`). */
  mime: string;
  size: number;
  /** Hex sha256 at share time. */
  sha256: string;
  mtimeMs: number;
  state: ArtifactState;
  sharedAt: number;
}

interface RawArtifactRow {
  id: string;
  session_id: string;
  project_id: string;
  tool_use_id: string;
  path: string;
  rel_path: string;
  title: string;
  note: string | null;
  mime: string;
  size: number;
  sha256: string;
  mtime_ms: number;
  state: string;
  shared_at: number;
}

/** Inserts the row unless its `tool_use_id` is already recorded; true when it was inserted. */
export function insertArtifact(db: Db, row: ArtifactRow): boolean {
  const result = db
    .prepare(
      `INSERT INTO artifacts (id, session_id, project_id, tool_use_id, path, rel_path, title,
         note, mime, size, sha256, mtime_ms, state, shared_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT DO NOTHING`,
    )
    .run(
      row.id,
      row.sessionId,
      row.projectId,
      row.toolUseId,
      row.path,
      row.relPath,
      row.title,
      row.note,
      row.mime,
      row.size,
      row.sha256,
      row.mtimeMs,
      row.state,
      row.sharedAt,
    );
  return Number(result.changes) > 0;
}

/** The session's artifacts, newest share first. */
export function listArtifacts(db: Db, sessionId: string): ArtifactRow[] {
  const rows = db
    .prepare("SELECT * FROM artifacts WHERE session_id = ? ORDER BY shared_at DESC, id DESC")
    .all(sessionId) as unknown as RawArtifactRow[];
  return rows.map(fromRaw);
}

export function getArtifact(db: Db, id: string): ArtifactRow | null {
  const raw = db.prepare("SELECT * FROM artifacts WHERE id = ?").get(id) as
    | RawArtifactRow
    | undefined;
  return raw ? fromRaw(raw) : null;
}

export function getArtifactByToolUse(db: Db, toolUseId: string): ArtifactRow | null {
  const raw = db.prepare("SELECT * FROM artifacts WHERE tool_use_id = ?").get(toolUseId) as
    | RawArtifactRow
    | undefined;
  return raw ? fromRaw(raw) : null;
}

export function countArtifacts(db: Db, sessionId: string): number {
  const row = db
    .prepare("SELECT COUNT(*) AS n FROM artifacts WHERE session_id = ?")
    .get(sessionId) as { n: number } | undefined;
  return Number(row?.n ?? 0);
}

/** Persists a re-check: the state and the size and mtime it was taken at (sha256 stays). */
export function updateArtifactCheck(
  db: Db,
  id: string,
  check: { state: ArtifactState; size: number; mtimeMs: number },
): void {
  db.prepare("UPDATE artifacts SET state = ?, size = ?, mtime_ms = ? WHERE id = ?").run(
    check.state,
    check.size,
    check.mtimeMs,
    id,
  );
}

function fromRaw(raw: RawArtifactRow): ArtifactRow {
  return {
    id: raw.id,
    sessionId: raw.session_id,
    projectId: raw.project_id,
    toolUseId: raw.tool_use_id,
    path: raw.path,
    relPath: raw.rel_path,
    title: raw.title,
    note: raw.note,
    mime: raw.mime,
    size: Number(raw.size),
    sha256: raw.sha256,
    mtimeMs: Number(raw.mtime_ms),
    state: raw.state as ArtifactState,
    sharedAt: Number(raw.shared_at),
  };
}
