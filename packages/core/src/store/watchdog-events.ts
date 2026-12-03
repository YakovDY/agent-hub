/**
 * The `watchdog_events` table (E04 Data schema, AD-67): one row per watchdog transition or
 * decision. Metadata only (spine AD-18): ids, kinds, states, times, reason codes and the tool
 * name. Never trace text, tool input or a reply.
 */
import type { AskReason, FlagReason, SubagentState } from "@agent-hub/contract";
import type { Db } from "./db.ts";

/** AD-67 kinds; story 4.3 adds the ask ones, story 4.4 the false-alarm ones. */
export type WatchdogEventKind =
  | "tracked"
  | "silence_start"
  | "ask_sent"
  | "ask_skipped"
  | "flagged"
  | "cleared"
  | "reset"
  | "long_running"
  | "finished"
  | "reopened"
  | "ambiguous_cpu"
  | "false_alarm"
  | "false_alarm_undone";

export interface WatchdogEventRow {
  id: string;
  sessionId: string;
  agentId: string;
  episodeId: string | null;
  at: number;
  kind: WatchdogEventKind;
  fromState: SubagentState | null;
  toState: SubagentState | null;
  reason: string | null;
  /** Codes only (tool name, pid, silent-since time, ask origin and channel). */
  detail: Record<string, string | number | boolean | null> | null;
}

interface RawEvent {
  id: string;
  session_id: string;
  agent_id: string;
  episode_id: string | null;
  at: number;
  kind: string;
  from_state: string | null;
  to_state: string | null;
  reason: string | null;
  detail_json: string | null;
}

export function insertWatchdogEvent(db: Db, row: WatchdogEventRow): void {
  db.prepare(
    `INSERT INTO watchdog_events (id, session_id, agent_id, episode_id, at, kind, from_state,
       to_state, reason, detail_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    row.id,
    row.sessionId,
    row.agentId,
    row.episodeId,
    row.at,
    row.kind,
    row.fromState,
    row.toState,
    row.reason,
    row.detail === null ? null : JSON.stringify(row.detail),
  );
}

/** Rows of one session, oldest first (tests; the story 4.4 log read). */
export function loadSessionEvents(db: Db, sessionId: string): WatchdogEventRow[] {
  return (
    db
      .prepare("SELECT * FROM watchdog_events WHERE session_id = ? ORDER BY at, rowid")
      .all(sessionId) as unknown as RawEvent[]
  ).map((raw) => ({
    id: raw.id,
    sessionId: raw.session_id,
    agentId: raw.agent_id,
    episodeId: raw.episode_id,
    at: raw.at,
    kind: raw.kind as WatchdogEventKind,
    fromState: raw.from_state as SubagentState | null,
    toState: raw.to_state as SubagentState | null,
    reason: raw.reason,
    detail: raw.detail_json === null ? null : (JSON.parse(raw.detail_json) as never),
  }));
}

/** The last silence episode of a subagent, rebuilt from its rows (core start). */
export interface StoredEpisode {
  episodeId: string;
  silentSince: number;
  askedAt: number | null;
  askSkipped: AskReason | null;
  flaggedAt: number | null;
  flagReason: FlagReason | null;
  endedAt: number | null;
  outcome: "recovered" | "finished" | "reset" | null;
}

/** Keyed `<sessionId>\0<agentId>`. */
export function loadEpisodes(db: Db): Map<string, StoredEpisode> {
  const rows = db
    .prepare(`SELECT * FROM watchdog_events WHERE episode_id IS NOT NULL ORDER BY at, rowid`)
    .all() as unknown as RawEvent[];
  const out = new Map<string, StoredEpisode>();
  for (const raw of rows) {
    const key = `${raw.session_id}\u0000${raw.agent_id}`;
    const current = out.get(key);
    if (raw.kind === "silence_start" && raw.episode_id !== null) {
      let silentSince = raw.at;
      if (raw.detail_json !== null) {
        const detail = JSON.parse(raw.detail_json) as { silentSince?: unknown };
        if (typeof detail.silentSince === "number") silentSince = detail.silentSince;
      }
      out.set(key, {
        episodeId: raw.episode_id,
        silentSince,
        askedAt: null,
        askSkipped: null,
        flaggedAt: null,
        flagReason: null,
        endedAt: null,
        outcome: null,
      });
    } else if (current && current.episodeId === raw.episode_id) {
      if (raw.kind === "ask_sent") {
        current.askedAt = raw.at;
      } else if (raw.kind === "ask_skipped") {
        current.askSkipped = raw.reason as AskReason | null;
      } else if (raw.kind === "flagged") {
        current.flaggedAt = raw.at;
        current.flagReason = raw.reason as FlagReason | null;
      } else if (raw.kind === "cleared") {
        current.endedAt = raw.at;
        current.outcome = "recovered";
      } else if (raw.kind === "reset" || raw.kind === "finished") {
        current.endedAt = raw.at;
        current.outcome = raw.kind;
      }
    }
  }
  return out;
}
