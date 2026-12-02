/**
 * The `attention_requests` table (E03 Data schema, AD-50, AD-59). Metadata, plus the display
 * detail (`detail_json`) while a row is `open` only (spine AD-18): every resolve sets it to
 * NULL in the same statement, and retention nulls any that a non-open row still holds.
 */
import type {
  AttentionChannel,
  AttentionDecision,
  AttentionDetail,
  AttentionKind,
  AttentionState,
  ResolvedBy,
} from "@agent-hub/contract";
import type { Db } from "./db.ts";

export interface AttentionRow {
  id: string;
  sessionId: string;
  projectId: string;
  agentId: string | null;
  kind: AttentionKind;
  toolName: string;
  toolUseId: string | null;
  hostRequestId: string | null;
  channel: AttentionChannel;
  state: AttentionState;
  openedAt: number;
  resolvedAt: number | null;
  resolvedBy: ResolvedBy;
  decision: AttentionDecision;
  deviceId: string | null;
  /** At least one paired interface was connected when it opened (AD-59). */
  desk: boolean;
}

interface RawAttentionRow {
  id: string;
  session_id: string;
  project_id: string;
  agent_id: string | null;
  kind: string;
  tool_name: string;
  tool_use_id: string | null;
  host_request_id: string | null;
  channel: string;
  state: string;
  opened_at: number;
  resolved_at: number | null;
  resolved_by: string | null;
  decision: string | null;
  device_id: string | null;
  desk: number;
  detail_json: string | null;
}

function fromRaw(raw: RawAttentionRow): AttentionRow {
  return {
    id: raw.id,
    sessionId: raw.session_id,
    projectId: raw.project_id,
    agentId: raw.agent_id,
    kind: raw.kind as AttentionKind,
    toolName: raw.tool_name,
    toolUseId: raw.tool_use_id,
    hostRequestId: raw.host_request_id,
    channel: raw.channel as AttentionChannel,
    state: raw.state as AttentionState,
    openedAt: raw.opened_at,
    resolvedAt: raw.resolved_at,
    resolvedBy: raw.resolved_by as ResolvedBy,
    decision: raw.decision as AttentionDecision,
    deviceId: raw.device_id,
    desk: raw.desk === 1,
  };
}

/** Inserts an open request with its display detail. */
export function insertAttention(db: Db, row: AttentionRow, detail: AttentionDetail): void {
  db.prepare(
    `INSERT INTO attention_requests (id, session_id, project_id, agent_id, kind, tool_name,
       tool_use_id, prompt_id, input_sha256, host_request_id, channel, state, opened_at,
       resolved_at, resolved_by, decision, device_id, desk, detail_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    row.id,
    row.sessionId,
    row.projectId,
    row.agentId,
    row.kind,
    row.toolName,
    row.toolUseId,
    row.hostRequestId,
    row.channel,
    row.state,
    row.openedAt,
    row.resolvedAt,
    row.resolvedBy,
    row.decision,
    row.deviceId,
    row.desk ? 1 : 0,
    JSON.stringify(detail),
  );
}

export interface AttentionResolution {
  state: Exclude<AttentionState, "open">;
  resolvedAt: number;
  resolvedBy: NonNullable<ResolvedBy>;
  decision: AttentionDecision;
  deviceId: string | null;
}

/**
 * Resolves an open row and drops its detail in one statement (AD-18). False when the row is
 * not open (or unknown): nothing changed.
 */
export function resolveAttention(db: Db, id: string, resolution: AttentionResolution): boolean {
  const result = db
    .prepare(
      `UPDATE attention_requests SET state = ?, resolved_at = ?, resolved_by = ?, decision = ?,
         device_id = ?, detail_json = NULL WHERE id = ? AND state = 'open'`,
    )
    .run(
      resolution.state,
      resolution.resolvedAt,
      resolution.resolvedBy,
      resolution.decision,
      resolution.deviceId,
      id,
    );
  return Number(result.changes) === 1;
}

export function getAttention(db: Db, id: string): AttentionRow | null {
  const raw = db.prepare("SELECT * FROM attention_requests WHERE id = ?").get(id) as
    | RawAttentionRow
    | undefined;
  return raw ? fromRaw(raw) : null;
}

/** The row of one tool call of a session (unique while `tool_use_id` is set). */
export function getAttentionByToolUse(
  db: Db,
  sessionId: string,
  toolUseId: string | null,
): AttentionRow | null {
  if (toolUseId === null) return null;
  const raw = db
    .prepare("SELECT * FROM attention_requests WHERE session_id = ? AND tool_use_id = ?")
    .get(sessionId, toolUseId) as RawAttentionRow | undefined;
  return raw ? fromRaw(raw) : null;
}

/**
 * Opens an existing row of the same tool call again (a request the host still holds after the
 * row was resolved, e.g. by the boot sweep): every column but `id` from `row`.
 */
export function reopenAttention(db: Db, row: AttentionRow, detail: AttentionDetail): void {
  db.prepare(
    `UPDATE attention_requests SET agent_id = ?, kind = ?, tool_name = ?, host_request_id = ?,
       channel = ?, state = ?, opened_at = ?, resolved_at = NULL, resolved_by = NULL,
       decision = NULL, device_id = NULL, desk = ?, detail_json = ? WHERE id = ?`,
  ).run(
    row.agentId,
    row.kind,
    row.toolName,
    row.hostRequestId,
    row.channel,
    row.state,
    row.openedAt,
    row.desk ? 1 : 0,
    JSON.stringify(detail),
    row.id,
  );
}

/** Rows resolved at or after `since`, newest first. */
export function listRecentAttention(db: Db, since: number, limit: number): AttentionRow[] {
  return (
    db
      .prepare(
        `SELECT * FROM attention_requests WHERE state != 'open' AND resolved_at >= ?
         ORDER BY resolved_at DESC, id DESC LIMIT ?`,
      )
      .all(since, limit) as unknown as RawAttentionRow[]
  ).map(fromRaw);
}

/**
 * Boot (story 3.4 replaces it): rows left open by a previous core run become `gone` by
 * `reconcile`, detail dropped. Returns how many.
 */
export function sweepOpenAttention(db: Db, at: number): number {
  const result = db
    .prepare(
      `UPDATE attention_requests SET state = 'gone', resolved_at = ?, resolved_by = 'reconcile',
         detail_json = NULL WHERE state = 'open'`,
    )
    .run(at);
  return Number(result.changes);
}
