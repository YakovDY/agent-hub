/**
 * The `subagents` table (E04 Data schema, AD-61, AD-62). Metadata only (spine AD-18): ids,
 * type, shape, states, times and the open tool's id, name and start. Never a
 * `background_tasks` description, tool input, prompt text or trace content.
 */
import type {
  FlagReason,
  SubagentEndReason,
  SubagentShape,
  SubagentState,
} from "@agent-hub/contract";
import type { Db } from "./db.ts";

export interface SubagentRow {
  sessionId: string;
  agentId: string;
  projectId: string;
  agentType: string;
  shape: SubagentShape;
  parentToolUseId: string | null;
  state: SubagentState;
  startedAt: number;
  endedAt: number | null;
  endReason: SubagentEndReason | null;
  lastSignAt: number;
  silentSince: number | null;
  episodeId: string | null;
  flaggedAt: number | null;
  flagReason: FlagReason | null;
  askedAt: number | null;
  longRunningAt: number | null;
  openToolUseId: string | null;
  openToolName: string | null;
  openToolStartedAt: number | null;
  /** The session's main transcript path, to find `meta.json` after a restart. */
  transcriptPath: string | null;
}

interface RawSubagentRow {
  session_id: string;
  agent_id: string;
  project_id: string;
  agent_type: string;
  shape: string;
  parent_tool_use_id: string | null;
  state: string;
  started_at: number;
  ended_at: number | null;
  end_reason: string | null;
  last_sign_at: number;
  silent_since: number | null;
  episode_id: string | null;
  flagged_at: number | null;
  flag_reason: string | null;
  asked_at: number | null;
  long_running_at: number | null;
  open_tool_use_id: string | null;
  open_tool_name: string | null;
  open_tool_started_at: number | null;
  transcript_path: string | null;
}

function fromRaw(raw: RawSubagentRow): SubagentRow {
  return {
    sessionId: raw.session_id,
    agentId: raw.agent_id,
    projectId: raw.project_id,
    agentType: raw.agent_type,
    shape: raw.shape as SubagentShape,
    parentToolUseId: raw.parent_tool_use_id,
    state: raw.state as SubagentState,
    startedAt: raw.started_at,
    endedAt: raw.ended_at,
    endReason: raw.end_reason as SubagentEndReason | null,
    lastSignAt: raw.last_sign_at,
    silentSince: raw.silent_since,
    episodeId: raw.episode_id,
    flaggedAt: raw.flagged_at,
    flagReason: raw.flag_reason as FlagReason | null,
    askedAt: raw.asked_at,
    longRunningAt: raw.long_running_at,
    openToolUseId: raw.open_tool_use_id,
    openToolName: raw.open_tool_name,
    openToolStartedAt: raw.open_tool_started_at,
    transcriptPath: raw.transcript_path,
  };
}

/** Inserts or replaces the row of `(sessionId, agentId)`. */
export function upsertSubagent(db: Db, row: SubagentRow): void {
  db.prepare(
    `INSERT INTO subagents (session_id, agent_id, project_id, agent_type, shape, parent_tool_use_id,
       state, started_at, ended_at, end_reason, last_sign_at, silent_since, episode_id, flagged_at,
       flag_reason, asked_at, long_running_at, open_tool_use_id, open_tool_name,
       open_tool_started_at, transcript_path)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (session_id, agent_id) DO UPDATE SET
       project_id = excluded.project_id, agent_type = excluded.agent_type,
       shape = excluded.shape, parent_tool_use_id = excluded.parent_tool_use_id,
       state = excluded.state, started_at = excluded.started_at, ended_at = excluded.ended_at,
       end_reason = excluded.end_reason, last_sign_at = excluded.last_sign_at,
       silent_since = excluded.silent_since, episode_id = excluded.episode_id,
       flagged_at = excluded.flagged_at, flag_reason = excluded.flag_reason,
       asked_at = excluded.asked_at, long_running_at = excluded.long_running_at,
       open_tool_use_id = excluded.open_tool_use_id, open_tool_name = excluded.open_tool_name,
       open_tool_started_at = excluded.open_tool_started_at,
       transcript_path = excluded.transcript_path`,
  ).run(
    row.sessionId,
    row.agentId,
    row.projectId,
    row.agentType,
    row.shape,
    row.parentToolUseId,
    row.state,
    row.startedAt,
    row.endedAt,
    row.endReason,
    row.lastSignAt,
    row.silentSince,
    row.episodeId,
    row.flaggedAt,
    row.flagReason,
    row.askedAt,
    row.longRunningAt,
    row.openToolUseId,
    row.openToolName,
    row.openToolStartedAt,
    row.transcriptPath,
  );
}

/** Every stored subagent, oldest start first. */
export function loadSubagents(db: Db): SubagentRow[] {
  return (
    db
      .prepare("SELECT * FROM subagents ORDER BY started_at, session_id, agent_id")
      .all() as unknown as RawSubagentRow[]
  ).map(fromRaw);
}
