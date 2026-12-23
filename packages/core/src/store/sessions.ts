/**
 * The `sessions` table (arch-epic Data schema): metadata columns only, never session content
 * (AD-18). Rows are written through by the roster sink, one transaction per signal.
 */
import {
  type ActivityKind,
  type EndReason,
  type Holder,
  type Origin,
  type Session,
  type SessionRecord,
  type SessionState,
  toTime,
} from "@agent-hub/contract";
import { foreignRelativeCwd } from "../domain/foreign-paths.ts";
import { relativeCwdOf } from "../domain/membership.ts";
import type { Db } from "./db.ts";
import { rootOfStored } from "./projects.ts";

/** Moved to `@agent-hub/contract` (the Claude plugin imports it there); kept as a re-export. */
export type { SessionRecord };

interface RawSessionRow {
  session_id: string;
  provider: string;
  project_id: string;
  cwd: string;
  title: string | null;
  hub_title: string | null;
  origin: string;
  kind: string | null;
  state: string;
  state_since: number;
  waiting_for: string | null;
  activity_kind: string;
  activity_since: number;
  current_tool: string | null;
  live: number;
  pid: number | null;
  bg_id: string | null;
  bg_state: string | null;
  holder: string;
  end_reason: string | null;
  removed_at: number | null;
  first_seen_at: number;
  started_at: number | null;
  created_at: number | null;
  last_activity_at: number;
  last_hook_at: number | null;
  alert: string | null;
  alert_at: number | null;
  last_turn_end_at: number | null;
  seen_turn_end_at: number | null;
  prompted: number | null;
  warning: string | null;
  updated_at: number;
  root_path: string;
  owner: string | null;
}

function fromRaw(raw: RawSessionRow): SessionRecord {
  return {
    sessionId: raw.session_id,
    provider: raw.provider,
    projectId: raw.project_id,
    cwd: raw.cwd,
    // FB-83: a machine's paths are strings of another computer; no path rule of this one reads them.
    relativeCwd:
      raw.owner === null
        ? relativeCwdOf(raw.root_path, raw.cwd)
        : foreignRelativeCwd(rootOfStored(raw.root_path, raw.owner), raw.cwd),
    title: raw.title,
    hubTitle: raw.hub_title,
    origin: raw.origin as Origin,
    kind: raw.kind,
    state: raw.state as SessionState,
    stateSince: raw.state_since,
    waitingFor: raw.waiting_for,
    activityKind: raw.activity_kind as ActivityKind,
    activitySince: raw.activity_since,
    currentTool: raw.current_tool,
    live: raw.live === 1,
    pid: raw.pid,
    backgroundId: raw.bg_id,
    backgroundState: raw.bg_state,
    holder: raw.holder as Holder,
    endReason: raw.end_reason as EndReason | null,
    removedAt: raw.removed_at,
    firstSeenAt: raw.first_seen_at,
    startedAt: raw.started_at,
    ...(raw.created_at === null ? {} : { createdAt: raw.created_at }),
    lastActivityAt: raw.last_activity_at,
    lastHookAt: raw.last_hook_at,
    alert: raw.alert,
    alertAt: raw.alert_at,
    lastTurnEndAt: raw.last_turn_end_at,
    seenTurnEndAt: raw.seen_turn_end_at,
    prompted: raw.prompted === null ? null : raw.prompted === 1,
    warning: raw.warning,
    updatedAt: raw.updated_at,
  };
}

/**
 * The stored part of a wire `Session`; the roster adds the router's `steer`, the attention
 * domain's `attentionCount` and the artifact index's `artifactCount`.
 */
export type StoredWireSession = Omit<
  Session,
  "steer" | "attentionCount" | "artifactCount" | "subagentCounts"
>;

/** FB-26: the latest turn end when no hub client has shown it yet, else null. */
export function unseenTurnEndAtOf(record: SessionRecord): ReturnType<typeof toTime> | null {
  const { lastTurnEndAt, seenTurnEndAt } = record;
  if (lastTurnEndAt === null) return null;
  if (seenTurnEndAt !== null && seenTurnEndAt >= lastTurnEndAt) return null;
  return toTime(lastTurnEndAt);
}

export function toWireSession(record: SessionRecord): StoredWireSession {
  return {
    sessionId: record.sessionId,
    provider: record.provider,
    projectId: record.projectId,
    title: record.hubTitle ?? record.title,
    hubTitle: record.hubTitle,
    cwd: record.cwd,
    relativeCwd: record.relativeCwd,
    origin: record.origin,
    holder: record.holder,
    state: record.state,
    stateSince: toTime(record.stateSince),
    waitingFor: record.waitingFor,
    activity: {
      kind: record.activityKind,
      since: toTime(record.activitySince),
      tool: record.currentTool,
    },
    live: record.live,
    pid: record.pid,
    backgroundId: record.backgroundId,
    backgroundState: record.backgroundState,
    startedAt: record.startedAt === null ? null : toTime(record.startedAt),
    lastActivityAt: toTime(record.lastActivityAt),
    endReason: record.endReason,
    alert: record.alert,
    alertAt: record.alertAt === null ? null : toTime(record.alertAt),
    unseenTurnEndAt: unseenTurnEndAtOf(record),
    lastTurnEndAt: record.lastTurnEndAt === null ? null : toTime(record.lastTurnEndAt),
    warning: record.warning,
    ...(record.createdAt == null ? {} : { createdAt: toTime(record.createdAt) }),
  };
}

/** Every stored session of a registered project, with `relativeCwd` from its root. */
export function loadSessions(db: Db): SessionRecord[] {
  const rows = db
    .prepare(
      "SELECT s.*, p.root_path AS root_path, p.owner AS owner FROM sessions s JOIN projects p ON p.id = s.project_id ORDER BY s.first_seen_at, s.session_id",
    )
    .all() as unknown as RawSessionRow[];
  return rows.map(fromRaw);
}

/**
 * The distinct `cwd`s of the project's stored sessions (every directory a session of it was
 * seen starting in); history lists sessions per directory (AD-26).
 */
export function projectSessionCwds(db: Db, projectId: string, provider: string | null): string[] {
  const rows = db
    .prepare("SELECT DISTINCT cwd FROM sessions WHERE project_id = ? AND provider = ? ORDER BY cwd")
    .all(projectId, provider) as Array<{ cwd: string }>;
  return rows.map((row) => row.cwd);
}

/**
 * Restart rule (FB-15): a plugin has to report its sessions again, so every stored live session
 * becomes asleep until it does, except those of the providers in `keep` (FB-94: `resume`).
 */
export function sleepProviderSessions(db: Db, now: number, keep: readonly string[]): void {
  const except =
    keep.length === 0 ? "" : ` AND provider NOT IN (${keep.map(() => "?").join(", ")})`;
  db.prepare(
    `UPDATE sessions SET live = 0, state = 'asleep', activity_kind = 'sleeping',
       current_tool = NULL, waiting_for = NULL, state_since = ?, activity_since = ?, updated_at = ?
     WHERE live = 1${except}`,
  ).run(now, now, now, ...keep);
}

/**
 * Inserts the session or updates every column but `session_id`, `provider`, `project_id` and
 * `first_seen_at`, which are fixed at first sight.
 */
export function upsertSession(db: Db, r: SessionRecord): void {
  db.prepare(
    `INSERT INTO sessions (session_id, provider, project_id, cwd, title, origin, kind, state, state_since,
       waiting_for, activity_kind, activity_since, current_tool, live, pid, bg_id, bg_state,
       holder, end_reason, removed_at, first_seen_at, started_at, last_activity_at, last_hook_at,
       alert, alert_at, last_turn_end_at, seen_turn_end_at, prompted, warning, updated_at, hub_title, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (session_id) DO UPDATE SET
       cwd = excluded.cwd, title = excluded.title, origin = excluded.origin, kind = excluded.kind,
       state = excluded.state, state_since = excluded.state_since,
       waiting_for = excluded.waiting_for, activity_kind = excluded.activity_kind,
       activity_since = excluded.activity_since, current_tool = excluded.current_tool,
       live = excluded.live, pid = excluded.pid, bg_id = excluded.bg_id,
       bg_state = excluded.bg_state, holder = excluded.holder, end_reason = excluded.end_reason,
       removed_at = excluded.removed_at, started_at = excluded.started_at,
       last_activity_at = excluded.last_activity_at, last_hook_at = excluded.last_hook_at,
       alert = excluded.alert, alert_at = excluded.alert_at,
       last_turn_end_at = excluded.last_turn_end_at, seen_turn_end_at = excluded.seen_turn_end_at,
       prompted = excluded.prompted, warning = excluded.warning,
       updated_at = excluded.updated_at, hub_title = excluded.hub_title,
       created_at = excluded.created_at`,
  ).run(
    r.sessionId,
    r.provider,
    r.projectId,
    r.cwd,
    r.title,
    r.origin,
    r.kind,
    r.state,
    r.stateSince,
    r.waitingFor,
    r.activityKind,
    r.activitySince,
    r.currentTool,
    r.live ? 1 : 0,
    r.pid,
    r.backgroundId,
    r.backgroundState,
    r.holder,
    r.endReason,
    r.removedAt,
    r.firstSeenAt,
    r.startedAt,
    r.lastActivityAt,
    r.lastHookAt,
    r.alert,
    r.alertAt,
    r.lastTurnEndAt,
    r.seenTurnEndAt,
    r.prompted === null ? null : r.prompted ? 1 : 0,
    r.warning,
    r.updatedAt,
    r.hubTitle,
    r.createdAt ?? null,
  );
}

/** FB-34: a hook-covered session that never got a prompt lives this long at most (legacy rows). */
export const LEGACY_GHOST_MAX_LIFETIME_MS = 60_000;

/**
 * FB-34 start-up cleanup: flags as removed the not-live sessions of `provider` (the unprefixed
 * one, whose rows predate the `prompted` mark) that never got a prompt
 * and were not hub-launched or hosted. A row marked `prompted = 0` qualifies when it has no turn
 * end. A row from before migration 0019 (`prompted` NULL) cannot prove it, so it qualifies only
 * when it has no turn end and no metric event, never was working (stored state
 * is not working or waiting and has no alert) and lived under 60 s (`last_activity_at` minus
 * `started_at`, else `first_seen_at`). A session that ever had a host row got `prompted = 1`
 * from migration 0025, so it never qualifies. Returns the number of rows flagged.
 */
export function removePromptlessGhosts(db: Db, now: number, provider: string | null): number {
  const result = db
    .prepare(
      `UPDATE sessions SET removed_at = ?, updated_at = ?
       WHERE provider = ? AND live = 0 AND removed_at IS NULL
         AND origin <> 'hub' AND holder <> 'host'
         AND last_turn_end_at IS NULL
         AND (
           prompted = 0
           OR (
             prompted IS NULL
             AND state NOT IN ('working', 'waiting') AND alert IS NULL
             AND NOT EXISTS (SELECT 1 FROM metric_events m WHERE m.session_id = sessions.session_id)
             AND last_activity_at - COALESCE(started_at, first_seen_at) < ?
           )
         )`,
    )
    .run(now, now, provider, LEGACY_GHOST_MAX_LIFETIME_MS);
  return Number(result.changes);
}
