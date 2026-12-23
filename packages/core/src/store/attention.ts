/**
 * The `attention_requests` table (E03 Data schema, AD-50, AD-59). Metadata, plus the display
 * detail (`detail_json`) while a row is `open` only (spine AD-18): every resolve sets it to
 * NULL in the same statement, and retention nulls any that a non-open row still holds. A request
 * with its detail on demand (FB-83) never has either column.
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

/** The raw input and session-scope suggestions of an open request (`input_json`, AD-18). */
export interface StoredInput {
  input: Record<string, unknown>;
  suggestions: unknown[] | null;
}

export interface AttentionRow {
  id: string;
  sessionId: string;
  projectId: string;
  agentId: string | null;
  kind: AttentionKind;
  toolName: string;
  toolUseId: string | null;
  /** The `prompt_id` of a hook request (AD-50 matching); null for host requests. */
  promptId: string | null;
  /** SHA-256 of the canonical tool input (AD-50); null for host requests. */
  inputSha256: string | null;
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
  prompt_id: string | null;
  input_sha256: string | null;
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
  input_json: string | null;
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
    promptId: raw.prompt_id,
    inputSha256: raw.input_sha256,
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

const jsonOrNull = (value: object | null): string | null =>
  value === null ? null : JSON.stringify(value);

/** Inserts an open request with its display detail (null: on demand, nothing is stored). */
export function insertAttention(
  db: Db,
  row: AttentionRow,
  detail: AttentionDetail | null,
  stored: StoredInput | null,
): void {
  db.prepare(
    `INSERT INTO attention_requests (id, session_id, project_id, agent_id, kind, tool_name,
       tool_use_id, prompt_id, input_sha256, host_request_id, channel, state, opened_at,
       resolved_at, resolved_by, decision, device_id, desk, detail_json, input_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    row.id,
    row.sessionId,
    row.projectId,
    row.agentId,
    row.kind,
    row.toolName,
    row.toolUseId,
    row.promptId,
    row.inputSha256,
    row.hostRequestId,
    row.channel,
    row.state,
    row.openedAt,
    row.resolvedAt,
    row.resolvedBy,
    row.decision,
    row.deviceId,
    row.desk ? 1 : 0,
    jsonOrNull(detail),
    jsonOrNull(stored),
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
         device_id = ?, detail_json = NULL, input_json = NULL WHERE id = ? AND state = 'open'`,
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

/** FB-94: the session's requests that were answered, by the tool use they asked about. */
export function answeredToolUses(
  db: Db,
  sessionId: string,
): Array<{ toolUseId: string; state: "answered_in_hub" | "answered_elsewhere" }> {
  return db
    .prepare(
      `SELECT tool_use_id AS toolUseId, state FROM attention_requests
       WHERE session_id = ? AND tool_use_id IS NOT NULL
         AND state IN ('answered_in_hub', 'answered_elsewhere')`,
    )
    .all(sessionId) as Array<{
    toolUseId: string;
    state: "answered_in_hub" | "answered_elsewhere";
  }>;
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
 * FB-49 P12: the newest resolved row of a session with this producer key (`host_request_id`) and
 * content hash (`input_sha256`): the same request again, to open under its own id.
 */
export function getResolvedAttentionByKey(
  db: Db,
  sessionId: string,
  key: string,
  inputSha256: string,
): AttentionRow | null {
  const raw = db
    .prepare(
      `SELECT * FROM attention_requests WHERE session_id = ? AND host_request_id = ?
         AND input_sha256 = ? AND state != 'open' ORDER BY opened_at DESC, id DESC LIMIT 1`,
    )
    .get(sessionId, key, inputSha256) as RawAttentionRow | undefined;
  return raw ? fromRaw(raw) : null;
}

/**
 * FB-49 P12, boot: a plugin's requests the previous run left open end `gone` (resolved by
 * `reconcile`) before anything is served; the plugin sends them again and they reopen. The rows
 * of `keepProvider` (the in-process producer, which settles its own at the reconcile) stay.
 * Returns how many ended.
 */
export function endForeignOpenAttention(db: Db, keepProvider: string | null, at: number): number {
  const result = db
    .prepare(
      `UPDATE attention_requests SET state = 'gone', resolved_at = ?, resolved_by = 'reconcile',
         decision = NULL, device_id = NULL, detail_json = NULL, input_json = NULL
       WHERE state = 'open' AND session_id IN (SELECT session_id FROM sessions WHERE provider IS NOT ?)`,
    )
    .run(at, keepProvider);
  return Number(result.changes);
}

/**
 * Opens an existing row of the same tool call again (a request the host still holds after the
 * row was resolved, e.g. by a reconcile, a session end or an earlier answer): every column but `id` from `row`.
 */
export function reopenAttention(
  db: Db,
  row: AttentionRow,
  detail: AttentionDetail | null,
  stored: StoredInput | null,
): void {
  db.prepare(
    `UPDATE attention_requests SET agent_id = ?, kind = ?, tool_name = ?, prompt_id = ?,
       input_sha256 = ?, host_request_id = ?,
       channel = ?, state = ?, opened_at = ?, resolved_at = NULL, resolved_by = NULL,
       decision = NULL, device_id = NULL, desk = ?, detail_json = ?, input_json = ? WHERE id = ?`,
  ).run(
    row.agentId,
    row.kind,
    row.toolName,
    row.promptId,
    row.inputSha256,
    row.hostRequestId,
    row.channel,
    row.state,
    row.openedAt,
    row.desk ? 1 : 0,
    jsonOrNull(detail),
    jsonOrNull(stored),
    row.id,
  );
}

/**
 * Takes the tool-use id off a resolved row, so another request of the same tool call can hold it
 * (it is unique in a session). An open row keeps its own.
 */
export function releaseToolUse(db: Db, id: string): void {
  db.prepare(
    "UPDATE attention_requests SET tool_use_id = NULL WHERE id = ? AND state != 'open'",
  ).run(id);
}

/**
 * An open row's `tool_use_id` (a late match, AD-50) and/or `channel` (the held connection
 * closed, AD-56). False when the row is not open or a unique `(session, tool_use_id)` clash
 * refused the id.
 */
export function updateOpenAttention(
  db: Db,
  id: string,
  change: { toolUseId?: string; channel?: AttentionChannel },
): boolean {
  const sets: string[] = [];
  const values: (string | null)[] = [];
  if (change.toolUseId !== undefined) {
    sets.push("tool_use_id = ?");
    values.push(change.toolUseId);
  }
  if (change.channel !== undefined) {
    sets.push("channel = ?");
    values.push(change.channel);
  }
  if (sets.length === 0) return false;
  try {
    const result = db
      .prepare(`UPDATE attention_requests SET ${sets.join(", ")} WHERE id = ? AND state = 'open'`)
      .run(...values, id);
    return Number(result.changes) === 1;
  } catch {
    return false;
  }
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

/** An open row as a restarted core reloads it (story 3.4, AD-56). */
export interface OpenAttention {
  row: AttentionRow;
  detail: AttentionDetail | null;
  /** Null for a row written before migration 0011. */
  stored: StoredInput | null;
}

/** Every row still `open`, oldest first: what the previous core run left waiting. */
export function listOpenAttention(db: Db): OpenAttention[] {
  const raws = db
    .prepare("SELECT * FROM attention_requests WHERE state = 'open' ORDER BY opened_at, id")
    .all() as unknown as RawAttentionRow[];
  return raws.map((raw) => ({
    row: fromRaw(raw),
    detail: parseJson<AttentionDetail>(raw.detail_json),
    stored: parseJson<StoredInput>(raw.input_json),
  }));
}

function parseJson<T>(text: string | null): T | null {
  if (text === null) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}
