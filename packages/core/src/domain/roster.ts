/**
 * The roster reducer (AD-25): one synchronous `apply(signal) -> Change[]` that alone defines
 * session state. This story implements the poll path of the arch-epic transition table (rows
 * P1–P9, X1, X2), membership, the state rows of the activity table and the `agentsPoll`
 * health. Story 1.5 adds hook rows H1–H15 on the same entries; the fields those rows set
 * (`lastStateHookMono`, `tombstone`, `endReason`) already exist so P2, P6/P7 and X1 `ended`
 * work now.
 *
 * Rows whose `cwd` is under no registered root (and whose `sessionId` is unknown) are dropped
 * here in the same tick: they are never stored, logged, evented or kept, beyond the realpath
 * cache in `Membership` (AD-4).
 */
import {
  DEFAULT_HEALTH,
  type EndReason,
  type Health,
  type Session,
  type SessionState,
  toTime,
} from "@agent-hub/contract";
import type { AgentRow } from "../adapters/agents-poller/row.ts";
import type { Logger } from "../log.ts";
import { type SessionRecord, toWireSession } from "../store/sessions.ts";
import { deriveActivity } from "./activity.ts";
import { Membership, type Root } from "./membership.ts";
import type { PollSignal, ProbeSignal, Signal } from "./signals.ts";

/** Two failed polls in a row set `agentsPoll` to `failing`; one success sets `ok`. */
export const FAILED_POLLS_TO_FAIL = 2;
/** X1: successful polls in a row that miss a live session before it is gone. */
export const MISSES_TO_GONE = 2;
/** X2: dead probe ticks in a row (while polls fail) before a live session is gone. */
export const DEAD_PROBES_TO_GONE = 2;
export const TITLE_MAX = 200;
const CENSUS_MAX = 32;
const STATUS_LOG_MAX = 32;

/** `endReason` values that make a gone session `ended` rather than `asleep`. */
const ENDED_REASONS: ReadonlySet<EndReason> = new Set(["clear", "logout", "prompt_input_exit"]);

/** Per-session reducer state: the stored record plus memory-only fields. */
export interface RosterEntry {
  record: SessionRecord;
  /** Successful polls in a row that did not list the session (X1). */
  missCount: number;
  /** Probe ticks in a row with a dead PID while polls fail (X2). */
  probeDeadCount: number;
  /** Monotonic time of the last hook that changed `state` or `waitingFor` (story 1.5). */
  lastStateHookMono: number;
  /** Set by `SessionEnd` (story 1.7): late rows of that PID are ignored until `untilMono`. */
  tombstone: { pid: number; untilMono: number } | null;
}

export type Change =
  | {
      kind: "session";
      /** The record after the signal; written through by the sink. */
      record: SessionRecord;
      session: Session;
      /** `added`: it entered the roster; `updated`: a wire field of a roster session changed. */
      event: "added" | "updated" | "none";
    }
  | { kind: "health"; health: Health };

export interface RosterOptions {
  /** Registered roots, read when a signal is applied (never cached across signals). */
  roots: () => readonly Root[];
  isAlive: (pid: number) => boolean;
  hookGraceMs: number;
  rosterWindowMs: number;
  membership?: Membership;
  log?: Logger;
}

interface Touched {
  entry: RosterEntry;
  /** JSON of the record before the signal; null for a session created by it. */
  before: string | null;
  wireBefore: string | null;
  wasInRoster: boolean;
}

/** `busy` → working, `waiting` → waiting, `idle` → idle; anything else is unknown (null). */
export function mapStatus(
  status: string | null | undefined,
  waitingFor: string | null | undefined,
): { state: SessionState; waitingFor: string | null } | null {
  switch (status) {
    case "busy":
      return { state: "working", waitingFor: null };
    case "waiting":
      return { state: "waiting", waitingFor: snakeCase(waitingFor) };
    case "idle":
      return { state: "idle", waitingFor: null };
    default:
      return null;
  }
}

/** `"permission prompt"` / `"permissionPrompt"` → `"permission_prompt"`; empty → null. */
export function snakeCase(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const snake = value
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
  return snake.length > 0 ? snake : null;
}

function titleOf(name: string | null | undefined): string | null {
  if (typeof name !== "string") return null;
  const trimmed = name.trim();
  return trimmed.length > 0 ? trimmed.slice(0, TITLE_MAX) : null;
}

/** A status value safe for the census and the log: at most 32 printable characters. */
function censusValue(status: string): string {
  const cut = status.slice(0, STATUS_LOG_MAX);
  return /^[\x20-\x7e]+$/.test(cut) ? cut : "(unprintable)";
}

export class Roster {
  private readonly options: RosterOptions;
  private readonly membership: Membership;
  private readonly entries = new Map<string, RosterEntry>();
  private agentsPoll: Health["agentsPoll"] = "ok";
  private failedPolls = 0;
  private lastPollAt: number | null = null;
  private readonly unknownStatuses = new Set<string>();

  constructor(options: RosterOptions) {
    this.options = options;
    this.membership = options.membership ?? new Membership();
  }

  /** Loads stored sessions (boot). Memory-only fields start fresh. */
  load(records: readonly SessionRecord[]): void {
    for (const record of records) {
      this.entries.set(record.sessionId, newEntry({ ...record }));
    }
  }

  /** The entry of a session (tests seed the fields later stories set). */
  entry(sessionId: string): RosterEntry | undefined {
    return this.entries.get(sessionId);
  }

  get size(): number {
    return this.entries.size;
  }

  get health(): Health {
    return {
      ...DEFAULT_HEALTH,
      agentsPoll: this.agentsPoll,
      lastPollAt: this.lastPollAt === null ? null : toTime(this.lastPollAt),
    };
  }

  /** `status` values seen that the reducer does not map (for doctor, story 1.11). */
  get unknownStatusCensus(): string[] {
    return [...this.unknownStatuses];
  }

  /** True when any live session is working or waiting (busy poll cadence). */
  anyBusy(): boolean {
    for (const { record } of this.entries.values()) {
      if (record.live && (record.state === "working" || record.state === "waiting")) return true;
    }
    return false;
  }

  /** PIDs of live sessions, for the process probe. */
  livePids(): number[] {
    const pids: number[] = [];
    for (const { record } of this.entries.values()) {
      if (record.live && record.pid !== null) pids.push(record.pid);
    }
    return pids;
  }

  /** AD-26: not removed, and live or active within the roster window. */
  inRoster(record: SessionRecord, now: number): boolean {
    return (
      record.removedAt === null &&
      (record.live || record.lastActivityAt >= now - this.options.rosterWindowMs)
    );
  }

  /** The roster at `now`, newest activity first. */
  rosterSessions(now: number): Session[] {
    return [...this.entries.values()]
      .map((entry) => entry.record)
      .filter((record) => this.inRoster(record, now))
      .sort(
        (a, b) =>
          b.lastActivityAt - a.lastActivityAt ||
          (a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0),
      )
      .map(toWireSession);
  }

  /**
   * Drops every session of a removed project from memory (its rows went with the project).
   * Later polls see their `cwd` outside every root and drop them.
   */
  forgetProject(projectId: string): void {
    for (const [sessionId, entry] of this.entries) {
      if (entry.record.projectId === projectId) this.entries.delete(sessionId);
    }
  }

  apply(signal: Signal): Change[] {
    switch (signal.kind) {
      case "poll":
        return this.applyPoll(signal);
      case "pollFailed":
        return this.applyPollFailed();
      case "probe":
        return this.applyProbe(signal);
    }
  }

  // --- signals ---------------------------------------------------------------------------

  private applyPoll(signal: PollSignal): Change[] {
    const changes: Change[] = [];
    const now = signal.endedAt.wall;
    this.failedPolls = 0;
    this.lastPollAt = signal.startedAt.wall;
    if (this.agentsPoll !== "ok") {
      this.agentsPoll = "ok";
      changes.push({ kind: "health", health: this.health });
    }

    const touched = new Map<string, Touched>();
    const admitted = this.admitRows(signal.rows);
    const listed = new Set<string>();

    for (const { row, sessionId, place } of admitted) {
      listed.add(sessionId);
      const entry = this.entries.get(sessionId);
      if (!entry) {
        if (!place) continue;
        this.discover(sessionId, row, place, now, touched);
        continue;
      }
      // P2: a late row of a process that ended (SessionEnd tombstone).
      if (
        entry.tombstone &&
        signal.startedAt.mono < entry.tombstone.untilMono &&
        row.pid === entry.tombstone.pid
      ) {
        continue;
      }
      this.touch(entry, touched, now);
      if (!entry.record.live) this.revive(entry, row, now);
      else this.refresh(entry, row, signal, now);
    }

    // X1: live sessions this successful poll did not list.
    for (const entry of this.entries.values()) {
      const { record } = entry;
      if (!record.live || listed.has(record.sessionId)) continue;
      if (!(signal.startedAt.mono > entry.lastStateHookMono)) continue;
      this.touch(entry, touched, now);
      entry.missCount += 1;
      const dead = record.pid !== null && !this.options.isAlive(record.pid);
      if (entry.missCount >= MISSES_TO_GONE || dead) this.gone(entry, now);
    }

    changes.push(...this.finish(touched, now));
    return changes;
  }

  /** A failed poll changes no session (failed polls never count as misses). */
  private applyPollFailed(): Change[] {
    this.failedPolls += 1;
    if (this.failedPolls >= FAILED_POLLS_TO_FAIL && this.agentsPoll !== "failing") {
      this.agentsPoll = "failing";
      for (const entry of this.entries.values()) entry.probeDeadCount = 0;
      return [{ kind: "health", health: this.health }];
    }
    return [];
  }

  private applyProbe(signal: ProbeSignal): Change[] {
    const touched = new Map<string, Touched>();
    const now = signal.at.wall;
    for (const entry of this.entries.values()) {
      const { record } = entry;
      if (!record.live || record.pid === null) continue;
      const alive = signal.alive.get(record.pid);
      if (alive === undefined) continue;
      if (this.agentsPoll !== "failing" || alive) {
        entry.probeDeadCount = 0;
        continue;
      }
      // X2: polls fail, so absence comes from the probe alone.
      entry.probeDeadCount += 1;
      if (entry.probeDeadCount >= DEAD_PROBES_TO_GONE) {
        this.touch(entry, touched, now);
        this.gone(entry, now);
      }
    }
    return this.finish(touched, now);
  }

  // --- poll rows -------------------------------------------------------------------------

  /**
   * Rows with a `sessionId`, admitted by membership (known sessions bypass it), one per
   * `sessionId` (P9: the latest `startedAt` wins). Foreign rows leave no trace.
   */
  private admitRows(rows: readonly AgentRow[]): Array<{
    row: AgentRow;
    sessionId: string;
    place: ReturnType<Membership["admit"]>;
  }> {
    const roots = this.options.roots();
    const bySession = new Map<
      string,
      { row: AgentRow; sessionId: string; place: ReturnType<Membership["admit"]> }
    >();
    const duplicates = new Set<string>();
    for (const row of rows) {
      const sessionId = row.sessionId;
      if (typeof sessionId !== "string" || sessionId.length === 0) continue;
      const known = this.entries.has(sessionId);
      const place = known ? null : this.membership.admit(row.cwd, roots);
      if (!known && !place) continue;
      const previous = bySession.get(sessionId);
      if (previous) {
        duplicates.add(sessionId);
        if (row.startedAt <= previous.row.startedAt) continue;
      }
      bySession.set(sessionId, { row, sessionId, place });
    }
    for (const sessionId of duplicates) {
      this.options.log?.warn("agents_row_duplicate", { sessionId });
    }
    return [...bySession.values()];
  }

  /** P1: an unknown session under a registered root, created when its PID is alive. */
  private discover(
    sessionId: string,
    row: AgentRow,
    place: NonNullable<ReturnType<Membership["admit"]>>,
    now: number,
    touched: Map<string, Touched>,
  ): void {
    if (typeof row.pid === "number" && !this.options.isAlive(row.pid)) return;
    const mapped = this.mapRow(row) ?? { state: "idle" as const, waitingFor: null };
    const activity = deriveActivity(mapped.state, null, null, now);
    const record: SessionRecord = {
      sessionId,
      projectId: place.projectId,
      cwd: place.cwd,
      relativeCwd: place.relativeCwd,
      title: titleOf(row.name),
      origin: row.kind === "background" ? "background" : "cli",
      kind: row.kind,
      state: mapped.state,
      stateSince: now,
      waitingFor: mapped.state === "waiting" ? mapped.waitingFor : null,
      activityKind: activity.kind,
      activitySince: activity.since,
      currentTool: activity.tool,
      live: true,
      pid: row.pid ?? null,
      backgroundId: row.id ?? null,
      backgroundState: row.state ?? null,
      holder: "none",
      endReason: null,
      removedAt: null,
      firstSeenAt: now,
      startedAt: row.startedAt,
      lastActivityAt: now,
      lastHookAt: null,
      updatedAt: now,
    };
    const entry = newEntry(record);
    this.entries.set(sessionId, entry);
    touched.set(sessionId, { entry, before: null, wireBefore: null, wasInRoster: false });
  }

  /** P3: a known session that is not live is listed again. */
  private revive(entry: RosterEntry, row: AgentRow, now: number): void {
    const { record } = entry;
    const mapped = this.mapRow(row) ?? { state: "idle" as const, waitingFor: null };
    record.live = true;
    record.endReason = null;
    entry.tombstone = null;
    entry.missCount = 0;
    entry.probeDeadCount = 0;
    this.followRow(record, row);
    this.setState(record, mapped.state, mapped.waitingFor, now);
  }

  /** P4–P8: a known live session is listed. */
  private refresh(entry: RosterEntry, row: AgentRow, signal: PollSignal, now: number): void {
    const { record } = entry;
    entry.missCount = 0;
    this.followRow(record, row);
    const mapped = this.mapRow(row);
    if (!mapped) return; // P8
    if (mapped.state === record.state) {
      // P5: the poll agrees; it may refine `waitingFor`.
      if (record.state === "waiting" && mapped.waitingFor !== null) {
        record.waitingFor = mapped.waitingFor;
      }
      return;
    }
    // P6 / P7: a poll moves state only when it started after the hook grace.
    if (signal.startedAt.mono >= entry.lastStateHookMono + this.options.hookGraceMs) {
      this.setState(record, mapped.state, mapped.waitingFor, now);
    }
  }

  /** P4 fields: `pid`, background id and state follow each row; origin and title fill in. */
  private followRow(record: SessionRecord, row: AgentRow): void {
    const pid = row.pid ?? null;
    if (pid !== record.pid) {
      record.pid = pid;
      record.startedAt = row.startedAt;
    }
    record.kind = row.kind;
    record.backgroundId = row.id ?? null;
    record.backgroundState = row.state ?? null;
    if (record.origin === "unknown") {
      record.origin = row.kind === "background" ? "background" : "cli";
    }
    if (record.title === null) record.title = titleOf(row.name);
  }

  /** The row's mapped state, or null for an unknown `status` (recorded for doctor). */
  private mapRow(row: AgentRow): ReturnType<typeof mapStatus> {
    const mapped = mapStatus(row.status, row.waitingFor);
    if (!mapped && typeof row.status === "string") this.recordUnknownStatus(row.status);
    return mapped;
  }

  private recordUnknownStatus(status: string): void {
    const value = censusValue(status);
    if (this.unknownStatuses.has(value) || this.unknownStatuses.size >= CENSUS_MAX) return;
    this.unknownStatuses.add(value);
    this.options.log?.warn("agents_status_unknown", { status: value });
  }

  // --- state -----------------------------------------------------------------------------

  /** X1 / X2: the process is gone; `ended` after a clear/logout/exit end, else `asleep`. */
  private gone(entry: RosterEntry, now: number): void {
    const { record } = entry;
    record.live = false;
    entry.missCount = 0;
    entry.probeDeadCount = 0;
    const ended = record.endReason !== null && ENDED_REASONS.has(record.endReason);
    this.setState(record, ended ? "ended" : "asleep", null, now);
  }

  /** Sets state (moving `stateSince` and `lastActivityAt` on a change) and the activity. */
  private setState(
    record: SessionRecord,
    state: SessionState,
    waitingFor: string | null,
    now: number,
  ): void {
    if (record.state !== state) {
      record.state = state;
      record.stateSince = now;
      record.lastActivityAt = now;
    }
    record.waitingFor = state === "waiting" ? waitingFor : null;
    const activity = deriveActivity(
      record.state,
      null,
      { kind: record.activityKind, tool: record.currentTool, since: record.activitySince },
      now,
    );
    record.activityKind = activity.kind;
    record.currentTool = activity.tool;
    record.activitySince = activity.since;
  }

  // --- changes ---------------------------------------------------------------------------

  private touch(entry: RosterEntry, touched: Map<string, Touched>, now: number): void {
    const { sessionId } = entry.record;
    if (touched.has(sessionId)) return;
    touched.set(sessionId, {
      entry,
      before: JSON.stringify(entry.record),
      wireBefore: JSON.stringify(toWireSession(entry.record)),
      wasInRoster: this.inRoster(entry.record, now),
    });
  }

  /**
   * One change per session whose record changed. Events only for roster sessions: entering
   * the roster is `added`, staying in it with another wire object is `updated`. Removed
   * sessions are written but never evented (story 1.9 adds row R1).
   */
  private finish(touched: Map<string, Touched>, now: number): Change[] {
    const changes: Change[] = [];
    for (const { entry, before, wireBefore, wasInRoster } of touched.values()) {
      const { record } = entry;
      if (before !== null && JSON.stringify(record) === before) continue;
      record.updatedAt = now;
      const session = toWireSession(record);
      const isIn = this.inRoster(record, now);
      let event: "added" | "updated" | "none" = "none";
      if (isIn && !wasInRoster) event = "added";
      else if (isIn && JSON.stringify(session) !== wireBefore) event = "updated";
      changes.push({ kind: "session", record: { ...record }, session, event });
    }
    return changes;
  }
}

function newEntry(record: SessionRecord): RosterEntry {
  return {
    record,
    missCount: 0,
    probeDeadCount: 0,
    lastStateHookMono: Number.NEGATIVE_INFINITY,
    tombstone: null,
  };
}
