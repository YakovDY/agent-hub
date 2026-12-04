/**
 * The roster reducer (AD-25): one synchronous `apply(signal) -> Change[]` that alone defines
 * session state. It implements the arch-epic transition table's poll rows (P1–P9, X1, X2),
 * hook rows H1–H15 (story 1.5; H15 `SessionEnd` and its tombstone, story 1.7), membership,
 * the activity table, the Swttch registry's `holder` / `origin` (story 1.8), row R1 and
 * removal, the roster window with its sweep (story 1.9; every 5 min since FB-13) and the `agentsPoll` /
 * `swttch` / `history` / `lastHookAt` health. E02 adds the session host rows HL1–HL5, P1′ and
 * (story 4) HL6 with the derived `warning` (`continued_in_hub`, `second_writer`).
 *
 * Rows and hooks whose `cwd` is under no registered root (and whose `sessionId` is unknown)
 * are dropped here in the same tick: they are never stored, logged, evented, counted or kept,
 * beyond the realpath cache in `Membership` (AD-4).
 */
import {
  DEFAULT_HEALTH,
  type EndReason,
  type Health,
  type Holder,
  type Origin,
  type Session,
  SessionAlert,
  type SessionState,
  SessionWarning,
  type SteerCapabilities,
  type SubagentCounts,
  toTime,
} from "@agent-hub/contract";
import { CLAUDE_PROVIDER, type ParsedReport } from "@agent-hub/contract/provider";
import { type HostView, type PluginRoute, steerOf } from "../actuators/message-router.ts";
import type { AgentRow } from "../adapters/agents-poller/row.ts";
import type { HookEventName } from "../adapters/hook-ingress/meta.ts";
import type { Logger } from "../log.ts";
import { type SessionRecord, toWireSession } from "../store/sessions.ts";
import { activityKindOf, deriveActivity } from "./activity.ts";
import { Membership, type Root } from "./membership.ts";
import type {
  HistoryHealthSignal,
  HookSignal,
  HostSignal,
  PollSignal,
  ProbeSignal,
  ProviderOffSignal,
  ProviderSignal,
  RegistryRoute,
  RegistrySignal,
  Signal,
  SweepSignal,
} from "./signals.ts";

/** Two failed polls in a row set `agentsPoll` to `failing`; one success sets `ok`. */
export const FAILED_POLLS_TO_FAIL = 2;
/** X1: successful polls in a row that miss a live session before it is gone. */
export const MISSES_TO_GONE = 2;
/** X2: dead probe ticks in a row (while polls fail) before a live session is gone. */
export const DEAD_PROBES_TO_GONE = 2;
export const TITLE_MAX = 200;
const CENSUS_MAX = 32;
const STATUS_LOG_MAX = 32;
/** `closedToolIds` keeps the last this many `tool_use_id`s (H7 guard against late hooks). */
export const CLOSED_TOOL_IDS_MAX = 256;
/** `waitOwner` of a wait set by the main agent's hook. */
export const MAIN_AGENT = "main";

/** `Session.alert` set by rows A1 and A2 (AD-58). */
const TURN_ERROR = SessionAlert.turnError;

/** `endReason` values that make a gone session `ended` rather than `asleep`. */
const ENDED_REASONS: ReadonlySet<EndReason> = new Set(["clear", "logout", "prompt_input_exit"]);
/** One session flagged by `removeAsleep`. */
export interface RemoveAsleepEntry {
  record: SessionRecord;
  previousRemovedAt: number | null;
  visible: boolean;
}

/** States a session may be removed in (AD-26); R1 clears `removed` on leaving them for work. */
const RESTING_STATES: ReadonlySet<SessionState> = new Set(["idle", "asleep", "ended"]);
const WORKING_STATES: ReadonlySet<SessionState> = new Set(["working", "waiting"]);
/** `historyDays` default (arch-epic Config), as ms. */
export const DEFAULT_HISTORY_MS = 90 * 24 * 3_600_000;
const END_REASONS: ReadonlySet<string> = new Set<EndReason>([
  "clear",
  "resume",
  "logout",
  "prompt_input_exit",
  "other",
]);
/** H15: late hooks (H4) and poll rows (P2) of an ended process are ignored this long. */
export const END_TOMBSTONE_MS = 10_000;

/**
 * H15: the `SessionEnd` `reason` as an `EndReason`. The contract enum is closed, so a missing
 * or unknown value is `other` (every value outside the ended set already means asleep).
 */
export function endReasonOf(reason: string | undefined): EndReason {
  return reason !== undefined && END_REASONS.has(reason) ? (reason as EndReason) : "other";
}

/** An open tool call (H7), keyed by `tool_use_id` in `openTools`. */
export interface OpenTool {
  name: string;
  /** null for the main agent. */
  agentId: string | null;
  startedMono: number;
}

/** A bounded set that forgets its oldest member beyond `max` (`closedToolIds`). */
export class RecentIds {
  private readonly ids = new Set<string>();
  private readonly max: number;
  constructor(max = CLOSED_TOOL_IDS_MAX) {
    this.max = max;
  }
  has(id: string): boolean {
    return this.ids.has(id);
  }
  add(id: string): void {
    this.ids.delete(id);
    this.ids.add(id);
    if (this.ids.size > this.max) {
      const oldest = this.ids.values().next();
      if (!oldest.done) this.ids.delete(oldest.value);
    }
  }
  get size(): number {
    return this.ids.size;
  }
}

/** Per-session reducer state: the stored record plus memory-only fields. */
export interface RosterEntry {
  record: SessionRecord;
  /** Successful polls in a row that did not list the session (X1). */
  missCount: number;
  /** Probe ticks in a row with a dead PID while polls fail (X2). */
  probeDeadCount: number;
  /** Monotonic time of the last hook that changed `state` or `waitingFor`. */
  lastStateHookMono: number;
  /**
   * Set by `SessionEnd` (H15): until `untilMono`, late hooks are ignored (H4) and so are poll
   * rows with `pid` (P2). A null `pid` (never known) still guards H4.
   */
  tombstone: { pid: number | null; untilMono: number } | null;
  /** Open tool calls by `tool_use_id` (memory only); the activity tool comes from here. */
  openTools: Map<string, OpenTool>;
  /** The last `CLOSED_TOOL_IDS_MAX` closed `tool_use_id`s. */
  closedToolIds: RecentIds;
  /** Who a `waiting` state waits for: `main`, a subagent's `agent_id`, or null. */
  waitOwner: string | null;
  /** `prompt_id` of the last `Stop`/`StopFailure` (H6/H7 guard against late hooks). */
  lastStoppedPromptId: string | null;
  /**
   * The hub sent `interrupt` (or `stop {interrupt}`) to the session's host since its last turn
   * started (memory only): an `error_during_execution` end is then the interrupt, not an
   * error (row A2 guard).
   */
  hubInterrupt: boolean;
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
  | { kind: "health"; health: Health }
  /** A roster session left the roster without a session change (the sweep's `aged_out`). */
  | {
      kind: "removed";
      sessionId: string;
      projectId: string;
      reason: "user" | "aged_out";
    }
  /** H7 `AskUserQuestion`, H10, H11, H13: bring the next poll forward (debounced). */
  | { kind: "pollSoon" }
  /** An admitted hook (not dropped as outside): its top-level field names, for the census. */
  | { kind: "hookSeen"; event: HookEventName; fields: string[] };

export interface RosterOptions {
  /** Registered roots, read when a signal is applied (never cached across signals). */
  roots: () => readonly Root[];
  isAlive: (pid: number) => boolean;
  hookGraceMs: number;
  rosterWindowMs: number;
  /** `historyDays` as ms: the sweep drops not-live sessions older than this from memory. */
  historyMs?: number;
  /** H15 tombstone length (`endTombstoneMs`, default 10 000). */
  endTombstoneMs?: number;
  membership?: Membership;
  log?: Logger;
  /** Row P5′ (AD-55): the session has an open `question` attention request (late-bound). */
  hasOpenQuestion?: (sessionId: string) => boolean;
}

/** What `remove` found: the session is unknown, busy, or now flagged removed. */
export type RemoveResult =
  | "not_found"
  | "active"
  | {
      /** The record after removal (written through by the caller). */
      record: SessionRecord;
      /** It was in the roster at `now`, just before the call. */
      wasInRoster: boolean;
      /**
       * `removedAt` before the call: null means this call set the flag, so
       * `session.removed {user}` is sent; it also undoes a failed write.
       */
      previousRemovedAt: number | null;
    };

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

/** FB-8: what a second writer's own hooks and poll row say about the session (memory only). */
interface WriterState {
  state: SessionState;
  waitingFor: string | null;
  since: number;
  tool: string | null;
  activitySince: number;
  /** Monotonic time of the last hook that changed the writer's state (poll grace, P6/P7). */
  lastHookMono: number;
  /** `prompt_id` of the writer's last `Stop`; its late prompt/tool hooks are dropped. */
  lastStoppedPromptId: string | null;
}

export class Roster {
  private readonly options: RosterOptions;
  private readonly membership: Membership;
  private readonly entries = new Map<string, RosterEntry>();
  private agentsPoll: Health["agentsPoll"] = "ok";
  private failedPolls = 0;
  private lastPollAt: number | null = null;
  /** Receive time (wall) of the last admitted hook. */
  private lastHookAt: number | null = null;
  private history: Health["history"] = "ok";
  /**
   * Wall time of the previous sweep (or of `load`): a session in the roster then and outside
   * it at the next sweep has aged out.
   */
  private lastSweepWall: number | null = null;
  private readonly unknownStatuses = new Set<string>();
  /** `health.swttch` as the last registry signal reported it. */
  private swttch: Health["swttch"] = DEFAULT_HEALTH.swttch;
  /** CLI PIDs of the last registry signal's admitted entries. */
  private registryPids = new Set<number>();
  /** `sessionId`s of the last registry signal's admitted entries. */
  private registrySessionIds = new Set<string>();
  /** The last registry signal's control routes (absent = every entry `missing`). */
  private registryRoutes: readonly RegistryRoute[] = [];
  /** Session hosts the launcher expects or that hold a session (E02 AD-43; memory only). */
  private readonly hostViews = new Map<string, HostView>();
  /** FB-8: the second writer's state per session; shown on the wire while the host is idle. */
  private readonly writerStates = new Map<string, WriterState>();
  private attentionCount: (sessionId: string) => number = () => 0;
  private artifactCount: (sessionId: string) => number = () => 0;
  private subagentCounts: (sessionId: string) => SubagentCounts = () => ({
    running: 0,
    silent: 0,
    flagged: 0,
  });

  constructor(options: RosterOptions) {
    this.options = options;
    this.membership = options.membership ?? new Membership();
  }

  /**
   * Loads stored sessions (boot). Memory-only fields start fresh. `now` starts the sweep's
   * bookkeeping: a session already outside the window at load is not in the snapshot and
   * gets no `aged_out` event.
   *
   * A live session stored with holder `host` whose `hosts` row is still open (`openHosts`)
   * keeps holder `host` with a held, unlinked host view (E02 story 3): `steer` says
   * `host_unreachable` until the host watcher links it (HL1), HL4 can end it, and it counts
   * against `maxHosts`. Any other stored `host` holder becomes `none`.
   *
   * `warning` (E02 story 4): `continued_in_hub` stays only for such a kept held view (its
   * `hosts` row has origin `continue`, or the stored warning says so); `second_writer` is
   * dropped and re-detected by HL6; every other session's warning is null.
   */
  load(
    records: readonly SessionRecord[],
    now: number,
    openHosts: ReadonlyArray<{
      sessionId: string;
      hostPid: number;
      claudePid: number | null;
      origin?: "launch" | "continue";
    }> = [],
  ): void {
    const open = new Map(openHosts.map((row) => [row.sessionId, row]));
    for (const record of records) {
      const row = open.get(record.sessionId);
      const held = record.holder === "host" && record.live && row !== undefined;
      const holder: Holder = record.holder === "host" && !held ? "none" : record.holder;
      const entry = newEntry({ ...record, holder });
      this.entries.set(record.sessionId, entry);
      if (held && row !== undefined) {
        this.hostViews.set(record.sessionId, {
          ...newHostView(),
          held: true,
          projectId: record.projectId,
          hostPid: row.hostPid,
          claudePid: row.claudePid,
          continued: row.origin === "continue" || record.warning === SessionWarning.continuedInHub,
        });
      }
      entry.record.warning = this.warningOf(entry.record);
    }
    this.lastSweepWall = now;
  }

  /**
   * The hub is about to send `interrupt` (or `stop {interrupt}`) to the session's host: the
   * turn end that follows is not an error (row A2 guard). Call before the command is sent, the
   * result frame can follow within milliseconds. No change is emitted.
   */
  expectInterrupt(sessionId: string): void {
    const entry = this.entries.get(sessionId);
    if (entry) entry.hubInterrupt = true;
  }

  /** The entry of a session (tests seed the fields later stories set). */
  entry(sessionId: string): RosterEntry | undefined {
    return this.entries.get(sessionId);
  }

  /**
   * The attention domain's open-request count per session (E03); set once at boot, after the
   * domain exists. Zero until then.
   */
  setAttentionCounter(count: (sessionId: string) => number): void {
    this.attentionCount = count;
  }

  /**
   * The artifact index's count per session (E02 story 6); set once at boot, after the artifact
   * service exists. Zero until then.
   */
  setArtifactCounter(count: (sessionId: string) => number): void {
    this.artifactCount = count;
  }

  /**
   * The watchdog domain's subagent counts per session (E04 AD-69); set once at boot, after the
   * domain exists. Zeros until then.
   */
  setSubagentCounter(counts: (sessionId: string) => SubagentCounts): void {
    this.subagentCounts = counts;
  }

  /** Whether a known session is in the roster window at `now` (removed ones never are). */
  isInRoster(sessionId: string, now: number): boolean {
    const entry = this.entries.get(sessionId);
    return entry !== undefined && this.inRoster(entry.record, now);
  }

  /**
   * The wire session: the stored fields (with the derived `warning`) plus the router's `steer`
   * (AD-40), the attention domain's `attentionCount` (E03) and the artifact index's
   * `artifactCount`.
   */
  wire(record: SessionRecord): Session {
    const w = this.writerOverlay(record);
    return {
      ...toWireSession(record),
      ...(w && {
        state: w.state,
        waitingFor: w.waitingFor,
        stateSince: toTime(w.since),
        activity: {
          ...activityKindOf(w.state, w.tool),
          since: toTime(w.activitySince),
        },
      }),
      steer:
        record.provider !== CLAUDE_PROVIDER
          ? WATCH_ONLY
          : steerOf(
              record,
              this.hostViews.get(record.sessionId),
              this.registrySessionIds.has(record.sessionId),
              this.pluginRouteOf(record),
            ),
      attentionCount: this.attentionCount(record.sessionId),
      artifactCount: this.artifactCount(record.sessionId),
      subagentCounts: this.subagentCounts(record.sessionId),
    };
  }

  /**
   * FB-8: the second writer's state when it shows on the wire: a host-held session whose
   * stored state is `idle` and whose writer works or waits; else null (the host's state wins).
   */
  private writerOverlay(record: SessionRecord): WriterState | null {
    if (record.state !== "idle" || !this.hostHolds(record)) return null;
    if (this.hostViews.get(record.sessionId)?.secondWriterPid == null) return null;
    const w = this.writerStates.get(record.sessionId);
    return w && w.state !== "idle" ? w : null;
  }

  /**
   * The plugin control route of a plugin-held session (E02 story 5), found by the same rule as
   * `registryHolds` (the entry with the session's PID when known, else its `sessionId`), so
   * holder and route never disagree. Undefined when not plugin-held or no route is known.
   */
  pluginRoute(sessionId: string): PluginRoute | undefined {
    const entry = this.entries.get(sessionId);
    return entry ? this.pluginRouteOf(entry.record) : undefined;
  }

  private pluginRouteOf(record: SessionRecord): PluginRoute | undefined {
    if (record.holder !== "plugin") return undefined;
    const found = this.registryRoutes.find((route) =>
      record.pid !== null ? route.pid === record.pid : route.sessionId === record.sessionId,
    );
    return found
      ? { state: found.state, actions: found.actions, version: found.version ?? null }
      : undefined;
  }

  /** The last Swttch registry signal lists the session's id (continue guard, AD-42). */
  registryListed(sessionId: string): boolean {
    return this.registrySessionIds.has(sessionId);
  }

  /**
   * The wire form of a roster session after a change outside its record (its attention count),
   * for a `session.updated`; null when the session is unknown or not in the roster at `now`
   * (removed and aged-out sessions are never evented).
   */
  wireIfInRoster(sessionId: string, now: number): Session | null {
    const entry = this.entries.get(sessionId);
    if (!entry || !this.inRoster(entry.record, now)) return null;
    return this.wire(entry.record);
  }

  /** The wire form of a known session, or null. */
  wireSession(sessionId: string): Session | null {
    const entry = this.entries.get(sessionId);
    return entry ? this.wire(entry.record) : null;
  }

  /** Session hosts holding a session now (HL1 seen, no HL4 yet), linked or not. */
  heldHostCount(): number {
    let count = 0;
    for (const [sessionId, view] of this.hostViews) {
      if (view.held && this.entries.get(sessionId)?.record.live) count += 1;
    }
    return count;
  }

  /** What the roster knows about the session's host, if anything. */
  hostView(sessionId: string): Readonly<HostView> | undefined {
    return this.hostViews.get(sessionId);
  }

  /**
   * The launcher is starting a host for `sessionId` (AD-41, AD-42): poll rows no longer give it
   * an origin or a title (P1′), and HL1 takes `title` (null for a continue: the session keeps
   * its own). No change is emitted.
   */
  expectHost(sessionId: string, launch: { title: string | null; projectId: string }): void {
    const view = this.hostViews.get(sessionId);
    if (view) {
      view.expected = true;
      view.title = launch.title;
      view.projectId = launch.projectId;
      return;
    }
    this.hostViews.set(sessionId, {
      ...newHostView(),
      expected: true,
      title: launch.title,
      projectId: launch.projectId,
    });
  }

  /** A launch that never reached HL1 gave up: forget the expectation. */
  forgetExpected(sessionId: string): void {
    const view = this.hostViews.get(sessionId);
    if (view && !view.held) this.hostViews.delete(sessionId);
    else if (view) view.expected = false;
  }

  get size(): number {
    return this.entries.size;
  }

  get health(): Health {
    return {
      ...DEFAULT_HEALTH,
      agentsPoll: this.agentsPoll,
      swttch: this.swttch,
      history: this.history,
      lastPollAt: this.lastPollAt === null ? null : toTime(this.lastPollAt),
      lastHookAt: this.lastHookAt === null ? null : toTime(this.lastHookAt),
    };
  }

  /** Receive time (wall ms) of the last admitted hook, or null before the first. */
  get lastHookWall(): number | null {
    return this.lastHookAt;
  }

  /** `status` values seen that the reducer does not map (for doctor, story 1.11). */
  get unknownStatusCensus(): string[] {
    return [...this.unknownStatuses];
  }

  /** True when any live session is working or waiting (busy poll cadence). */
  anyBusy(): boolean {
    for (const { record } of this.claudeEntries()) {
      if (record.live && (record.state === "working" || record.state === "waiting")) return true;
      if (this.writerOverlay(record) !== null) return true;
    }
    return false;
  }

  /** Live sessions (the load sampler's `live_sessions`). */
  liveCount(): number {
    let count = 0;
    for (const { record } of this.entries.values()) if (record.live) count += 1;
    return count;
  }

  /** PIDs of live sessions and of HL6 second writers, for the process probe. */
  livePids(): number[] {
    const pids: number[] = [];
    for (const { record } of this.claudeEntries()) {
      if (record.live && record.pid !== null) pids.push(record.pid);
    }
    for (const view of this.hostViews.values()) {
      if (view.secondWriterPid !== null) pids.push(view.secondWriterPid);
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
      .map((record) => this.wire(record));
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

  /**
   * `sessions.remove` (AD-26): flags a resting session (idle, asleep or ended) as removed.
   * A session that is already removed keeps its first `removedAt`. Only the hub's flag
   * changes; nothing reaches the agent, its process or its files. Row R1 clears it.
   */
  remove(sessionId: string, now: number): RemoveResult {
    const entry = this.entries.get(sessionId);
    if (!entry) return "not_found";
    const { record } = entry;
    if (!RESTING_STATES.has(record.state)) return "active";
    const wasInRoster = this.inRoster(record, now);
    const previousRemovedAt = record.removedAt;
    if (record.removedAt === null) {
      record.removedAt = now;
      record.updatedAt = now;
    }
    return { record: { ...record }, wasInRoster, previousRemovedAt };
  }

  /**
   * `sessions.removeAsleep` (FB-13): flags every not-live asleep/ended session of the project
   * as removed (in or out of the roster window). Returns only the newly flagged records;
   * `visible` says whether clients could still hold the row (in the roster at `now` or at the
   * last sweep), so `session.removed` goes out for those.
   */
  removeAsleep(projectId: string, now: number): RemoveAsleepEntry[] {
    const flagged: RemoveAsleepEntry[] = [];
    for (const { record } of this.entries.values()) {
      if (record.projectId !== projectId || record.live) continue;
      if (record.state !== "asleep" && record.state !== "ended") continue;
      if (record.removedAt !== null) continue;
      const visible =
        this.inRoster(record, now) ||
        (this.lastSweepWall !== null && this.inRoster(record, this.lastSweepWall));
      record.removedAt = now;
      record.updatedAt = now;
      flagged.push({ record: { ...record }, previousRemovedAt: null, visible });
    }
    return flagged;
  }

  /** Undoes `remove` when its write-through failed (memory stays equal to the store). */
  restoreRemovedAt(sessionId: string, removedAt: number | null): void {
    const entry = this.entries.get(sessionId);
    if (entry) entry.record.removedAt = removedAt;
  }

  apply(signal: Signal): Change[] {
    switch (signal.kind) {
      case "provider":
        return this.applyProvider(signal);
      case "providerOff":
        return this.applyProviderOff(signal);
      case "host":
        return this.applyHost(signal);
      case "poll":
        return this.applyPoll(signal);
      case "pollFailed":
        return this.applyPollFailed();
      case "probe":
        return this.applyProbe(signal);
      case "hook":
        return this.applyHook(signal);
      case "registry":
        return this.applyRegistry(signal);
      case "sweep":
        return this.applySweep(signal);
      case "historyHealth":
        return this.applyHistoryHealth(signal);
    }
  }

  /** Sessions of the built-in provider; the Claude signals never touch another provider's. */
  private *claudeEntries(): IterableIterator<RosterEntry> {
    for (const entry of this.entries.values()) {
      if (entry.record.provider === CLAUDE_PROVIDER) yield entry;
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
    // HL6 first, on the raw rows: another process's rows of a host-held session never reach
    // P9's dedupe or `followRow`; they only count as listing the session (X1).
    const writers = this.pollSecondWriters(signal, touched);
    const admitted = this.admitRows(writers.rows);
    const listed = new Set<string>(writers.listed);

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
        entry.tombstone.pid !== null &&
        row.pid === entry.tombstone.pid
      ) {
        continue;
      }
      this.touch(entry, touched, now);
      if (!entry.record.live) this.revive(entry, row, now);
      else this.refresh(entry, row, signal, now);
    }

    // X1: live sessions this successful poll did not list.
    for (const entry of this.claudeEntries()) {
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
      for (const entry of this.claudeEntries()) entry.probeDeadCount = 0;
      return [{ kind: "health", health: this.health }];
    }
    return [];
  }

  private applyProbe(signal: ProbeSignal): Change[] {
    const touched = new Map<string, Touched>();
    const now = signal.at.wall;
    for (const entry of this.claudeEntries()) {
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
    // HL6: a second writer whose process is dead at this tick is gone.
    for (const [sessionId, view] of this.hostViews) {
      if (view.secondWriterPid === null) continue;
      if (signal.alive.get(view.secondWriterPid) !== false) continue;
      const entry = this.entries.get(sessionId);
      if (entry) this.touch(entry, touched, now);
      this.clearSecondWriter(sessionId, view, "probe");
    }
    return this.finish(touched, now);
  }

  /**
   * The registry's full state: `holder` (and the `origin` upgrade) of every known session
   * follows it, and `health.swttch` takes its value. Idempotent: when nothing differs, nothing
   * changes and nothing is emitted.
   */
  private applyRegistry(signal: RegistrySignal): Change[] {
    const changes: Change[] = [];
    const now = signal.at.wall;
    const touched = new Map<string, Touched>();
    const sessionIds = new Set(signal.entries.map((entry) => entry.sessionId));
    // `steer.continue` of a not-live session follows whether the registry lists it (AD-42),
    // and `steer` of a plugin-held session follows its route (story 2.5): touch those before
    // the sets change, so the wire diff sees it.
    for (const entry of this.claudeEntries()) {
      const { sessionId, holder } = entry.record;
      if (
        holder === "plugin" ||
        this.registrySessionIds.has(sessionId) !== sessionIds.has(sessionId)
      ) {
        this.touch(entry, touched, now);
      }
    }
    this.registryPids = new Set(signal.entries.map((entry) => entry.pid));
    this.registrySessionIds = sessionIds;
    this.registryRoutes = signal.routes ?? [];
    if (this.swttch !== signal.swttch) {
      this.swttch = signal.swttch;
      changes.push({ kind: "health", health: this.health });
    }
    for (const entry of this.claudeEntries()) {
      const { record } = entry;
      const holder = this.holderOf(record);
      if (record.holder === holder && record.origin === this.registryOrigin(record)) continue;
      this.touch(entry, touched, now);
      this.followRegistry(record);
    }
    changes.push(...this.finish(touched, now));
    return changes;
  }

  /**
   * A live session is held by the plugin when a registry entry names its PID (or, while its
   * PID is unknown, its `sessionId`). `background` and `hub` sessions never are.
   */
  private registryHolds(record: SessionRecord): boolean {
    if (!record.live || record.origin === "background" || record.origin === "hub") return false;
    if (this.hostHolds(record)) return false;
    return record.pid !== null
      ? this.registryPids.has(record.pid)
      : this.registrySessionIds.has(record.sessionId);
  }

  /** The origin the registry implies: `unknown` and `cli` become `plugin` while it holds. */
  private registryOrigin(record: SessionRecord): Origin {
    if ((record.origin === "unknown" || record.origin === "cli") && this.registryHolds(record)) {
      return "plugin";
    }
    return record.origin;
  }

  /**
   * A session whose host link is down went not-live by a poll, probe or hook row: its host is
   * gone with it, so forget the view (else it would keep counting against `maxHosts` and a
   * later revival would show holder host). A linked host still reports HL4 itself. Either
   * way the HL6 second writer is forgotten: the session's liveness ended.
   */
  private dropUnlinkedHostView(sessionId: string): void {
    const view = this.hostViews.get(sessionId);
    this.writerStates.delete(sessionId);
    if (view?.held && !view.linked) this.hostViews.delete(sessionId);
    else if (view) view.secondWriterPid = null;
  }

  /**
   * `Session.warning` (AD-42, HL6), derived from the host view: `second_writer` while another
   * live process runs a host-held session, else `continued_in_hub` for a plugin-origin session
   * a continue host holds, else null. Recomputed in `finish` for every touched session.
   */
  private warningOf(record: SessionRecord): string | null {
    if (!this.hostHolds(record)) return null;
    const view = this.hostViews.get(record.sessionId);
    if (!view) return null;
    if (view.secondWriterPid !== null) return SessionWarning.secondWriter;
    if (view.continued && record.origin === "plugin") return SessionWarning.continuedInHub;
    return null;
  }

  /**
   * HL6's reference PID of a host-held session: the host's CLI (`claudePid`), else the
   * session's PID; null when the host does not hold it or neither is known (the first hook's
   * PID is then adopted as before).
   */
  private referencePid(record: SessionRecord): number | null {
    if (!this.hostHolds(record)) return null;
    return this.hostViews.get(record.sessionId)?.claudePid ?? record.pid;
  }

  /**
   * The PID of the session's `claude` CLI, whose children are the tools (E04 AD-63): the host's
   * CLI when a hub host holds the session, else the PID the session was last seen with; null
   * when neither is known.
   */
  cliPid(sessionId: string): number | null {
    const record = this.entry(sessionId)?.record;
    if (!record) return null;
    return this.referencePid(record) ?? record.pid;
  }

  private setSecondWriter(
    sessionId: string,
    view: HostView,
    pid: number,
    mono: number,
    now: number,
  ): void {
    if (view.secondWriterPid === pid) return;
    view.secondWriterPid = pid;
    view.secondWriterAtMono = mono;
    this.writerStates.set(sessionId, {
      state: "idle",
      waitingFor: null,
      since: now,
      tool: null,
      activitySince: now,
      lastHookMono: Number.NEGATIVE_INFINITY,
      lastStoppedPromptId: null,
    });
    this.options.log?.warn("second_writer_seen", { sessionId });
  }

  private clearSecondWriter(sessionId: string, view: HostView, by: string): void {
    if (view.secondWriterPid === null) return;
    view.secondWriterPid = null;
    this.writerStates.delete(sessionId);
    this.options.log?.info("second_writer_gone", { sessionId, by });
  }

  /** FB-8: move the writer's state; `since` follows a state change, the activity a kind/tool one. */
  private setWriterState(
    sessionId: string,
    state: SessionState,
    waitingFor: string | null,
    tool: string | null,
    now: number,
  ): boolean {
    const w = this.writerStates.get(sessionId);
    if (!w) return false;
    const next = state === "waiting" ? waitingFor : null;
    const before = activityKindOf(w.state, w.tool);
    const after = activityKindOf(state, tool);
    const changed = state !== w.state || next !== w.waitingFor;
    if (state !== w.state) w.since = now;
    if (before.kind !== after.kind || before.tool !== after.tool) w.activitySince = now;
    w.state = state;
    w.waitingFor = next;
    w.tool = tool;
    return changed;
  }

  /** FB-8: a main-agent hook of the second writer (Design Notes rows). */
  private writerHook(sessionId: string, signal: HookSignal): void {
    const { meta, at } = signal;
    const now = at.wall;
    const w = this.writerStates.get(sessionId);
    if (!w) return;
    const set = (state: SessionState, waitingFor: string | null, tool: string | null) => {
      if (this.setWriterState(sessionId, state, waitingFor, tool, now)) w.lastHookMono = at.mono;
    };
    const stale = meta.prompt_id !== undefined && meta.prompt_id === w.lastStoppedPromptId;
    switch (signal.event) {
      case "SessionStart":
        set("idle", null, null);
        break;
      case "UserPromptSubmit":
        if (!stale) set("working", null, null);
        break;
      case "PreToolUse":
        if (stale) break;
        if (meta.tool_name === "AskUserQuestion") set("waiting", "question", meta.tool_name);
        else set("working", null, meta.tool_name ?? null);
        break;
      case "PostToolUse":
      case "PostToolUseFailure":
      case "PermissionDenied":
        set("working", null, null);
        break;
      case "PermissionRequest":
        set(
          "waiting",
          meta.tool_name === "AskUserQuestion" ? "question" : "permission_prompt",
          meta.tool_name ?? null,
        );
        break;
      case "Notification":
        if (meta.notification_type === "permission_prompt") {
          set("waiting", "permission_prompt", w.tool);
        } else if (meta.notification_type === "idle_prompt") {
          set("idle", null, null);
        }
        break;
      case "Stop":
      case "StopFailure":
        if (meta.prompt_id !== undefined) w.lastStoppedPromptId = meta.prompt_id;
        set("idle", null, null);
        break;
      default:
        break;
    }
  }

  /** FB-8: the writer's own poll row, under the same grace rule as P6/P7. */
  private writerRow(sessionId: string, row: AgentRow, signal: PollSignal): void {
    const w = this.writerStates.get(sessionId);
    if (!w) return;
    const mapped = this.mapRow(row);
    if (!mapped) return;
    if (signal.startedAt.mono < w.lastHookMono + this.options.hookGraceMs) return;
    if (mapped.state === w.state) {
      // P5: the poll agrees; it may only refine `waitingFor` (`input_needed` keeps `question`).
      const coarser = w.waitingFor === "question" && mapped.waitingFor === "input_needed";
      if (w.state === "waiting" && mapped.waitingFor !== null && !coarser) {
        w.waitingFor = mapped.waitingFor;
      }
      return;
    }
    this.setWriterState(sessionId, mapped.state, mapped.waitingFor, null, signal.endedAt.wall);
  }

  /**
   * HL6 on a poll (raw rows, before P9). For a host-held session with a reference PID, a row
   * of another PID is that process's: when alive it is (or stays) the second writer, and it
   * never reaches `admitRows`/`followRow`, so the session's `pid` and state follow the host.
   * A second writer seen before this poll started and not listed by it is gone. Returns the
   * rows to admit and the sessions such foreign rows listed (no X1 miss for them).
   */
  private pollSecondWriters(
    signal: PollSignal,
    touched: Map<string, Touched>,
  ): { rows: AgentRow[]; listed: Set<string> } {
    const now = signal.endedAt.wall;
    const rows: AgentRow[] = [];
    const listed = new Set<string>();
    const foreign = new Map<string, number[]>();
    const foreignRows = new Map<string, AgentRow>();
    for (const row of signal.rows) {
      const sessionId = row.sessionId;
      const entry = typeof sessionId === "string" ? this.entries.get(sessionId) : undefined;
      const reference = entry ? this.referencePid(entry.record) : null;
      if (
        entry === undefined ||
        reference === null ||
        typeof row.pid !== "number" ||
        row.pid === reference
      ) {
        rows.push(row);
        continue;
      }
      const { sessionId: id } = entry.record;
      listed.add(id);
      const pids = foreign.get(id) ?? [];
      if (this.options.isAlive(row.pid)) {
        pids.push(row.pid);
        foreignRows.set(`${id}:${row.pid}`, row);
      }
      foreign.set(id, pids);
    }
    for (const [sessionId, view] of this.hostViews) {
      const entry = this.entries.get(sessionId);
      if (!entry || !this.hostHolds(entry.record)) continue;
      const pids = foreign.get(sessionId) ?? [];
      const current = view.secondWriterPid;
      if (current !== null && pids.includes(current)) {
        this.touch(entry, touched, now);
        const row = foreignRows.get(`${sessionId}:${current}`);
        if (row) this.writerRow(sessionId, row, signal);
        continue;
      }
      const next = pids[0];
      if (next !== undefined) {
        this.touch(entry, touched, now);
        this.setSecondWriter(sessionId, view, next, signal.startedAt.mono, now);
        const row = foreignRows.get(`${sessionId}:${next}`);
        if (row) this.writerRow(sessionId, row, signal);
      } else if (current !== null && signal.startedAt.mono > view.secondWriterAtMono) {
        this.touch(entry, touched, now);
        this.clearSecondWriter(sessionId, view, "poll");
      }
    }
    return { rows, listed };
  }

  /**
   * HL6 on a hook: a hook of a host-held session whose header PID is known and differs from
   * the reference PID comes from another process. Its `SessionStart` (PID alive) makes that
   * process the second writer (so does any other hook of a live PID while none is set), its
   * `SessionEnd` ends it. Its hooks never change the record's `pid`, `live` or `state` (the
   * record follows the host); its main-agent hooks feed `writerStates`, which the wire shows
   * while the host is idle (FB-8). True when handled.
   */
  private foreignHook(entry: RosterEntry, signal: HookSignal): boolean {
    const { record } = entry;
    const reference = this.referencePid(record);
    if (reference === null || signal.pid === null || signal.pid === reference) return false;
    const view = this.hostViews.get(record.sessionId);
    if (!view) return false;
    const adopt =
      signal.event === "SessionStart" ||
      (signal.event !== "SessionEnd" && view.secondWriterPid === null);
    if (adopt && this.pidAlive(signal.pid)) {
      this.setSecondWriter(record.sessionId, view, signal.pid, signal.at.mono, signal.at.wall);
    }
    if (signal.event === "SessionEnd") {
      if (view.secondWriterPid === signal.pid) {
        this.clearSecondWriter(record.sessionId, view, "session_end");
      }
    } else if (view.secondWriterPid === signal.pid && signal.meta.agent_id === undefined) {
      this.writerHook(record.sessionId, signal);
    }
    record.lastActivityAt = signal.at.wall;
    record.lastHookAt = signal.at.wall;
    return true;
  }

  /** A live session whose host said `ready` (HL1) and has not ended (HL4). */
  private hostHolds(record: SessionRecord): boolean {
    return record.live && this.hostViews.get(record.sessionId)?.held === true;
  }

  /** `host` while a session host holds it, else the registry's `plugin`, else `none`. */
  private holderOf(record: SessionRecord): Holder {
    if (this.hostHolds(record)) return "host";
    return this.registryHolds(record) ? "plugin" : "none";
  }

  /**
   * One rule for the registry signal, P1, P3/P4, the hook and the host rows: `holder` follows
   * the host view and the registry, and `origin` is upgraded to `plugin` while the registry
   * holds (never downgraded).
   */
  private followRegistry(record: SessionRecord): void {
    record.origin = this.registryOrigin(record);
    record.holder = this.holderOf(record);
  }

  /**
   * The roster sweep (AD-26; every 5 min since FB-13). A session in the roster at the previous sweep (or load) and
   * outside it now gets `removed {aged_out}`; its row stays (history). Then memory drops
   * not-live sessions whose `lastActivityAt` is older than `historyMs`, the rule retention
   * applies to stored rows. Removed and live sessions never age out of the window here:
   * removed ones already left it, live ones stay in it.
   */
  private applySweep(signal: SweepSignal): Change[] {
    const at = signal.at.wall;
    const since = this.lastSweepWall;
    const changes: Change[] = [];
    if (since !== null) {
      for (const { record } of this.entries.values()) {
        if (this.inRoster(record, since) && !this.inRoster(record, at)) {
          changes.push({
            kind: "removed",
            sessionId: record.sessionId,
            projectId: record.projectId,
            reason: "aged_out",
          });
        }
      }
    }
    const cutoff = at - (this.options.historyMs ?? DEFAULT_HISTORY_MS);
    let pruned = 0;
    for (const [sessionId, { record }] of this.entries) {
      if (!record.live && record.lastActivityAt < cutoff) {
        this.entries.delete(sessionId);
        pruned += 1;
      }
    }
    this.lastSweepWall = at;
    if (changes.length > 0 || pruned > 0) {
      this.options.log?.info("roster_swept", { agedOut: changes.length, pruned });
    }
    return changes;
  }

  /** `health.history` follows the last history read; a change is published once per flip. */
  private applyHistoryHealth(signal: HistoryHealthSignal): Change[] {
    const next: Health["history"] = signal.ok ? "ok" : "failing";
    if (next === this.history) return [];
    this.history = next;
    return [{ kind: "health", health: this.health }];
  }

  // --- session hosts (E02 rows HL1–HL4) ----------------------------------------------------

  /**
   * One frame from a session host's link. HL1 `ready`: the host holds the session (created
   * when unknown). HL2 `state` and HL3 `turn` follow the host for a host-held session (they
   * count as state hooks for the poll grace). HL4 `exiting` or the link lost with the host
   * gone: nothing holds it, not live, asleep, the CLI PID tombstoned. A link lost with the host
   * alive only makes `steer` say `host_unreachable`.
   */
  private applyHost(signal: HostSignal): Change[] {
    if (signal.sessionId.includes(":")) return [];
    const { sessionId, frame, at } = signal;
    const now = at.wall;
    const touched = new Map<string, Touched>();
    const entry = this.entries.get(sessionId);
    switch (frame.t) {
      case "ready":
        this.hostReady(sessionId, frame, signal, touched);
        break;
      case "state": {
        if (!entry || !this.hostHolds(entry.record)) break;
        this.touch(entry, touched, now);
        const state = frame.state === "starting" ? "idle" : frame.state;
        this.setState(entry, state, frame.waitingFor, now);
        if (state === "waiting") entry.waitOwner = MAIN_AGENT;
        entry.lastStateHookMono = at.mono;
        entry.record.lastActivityAt = now;
        break;
      }
      case "turn": {
        if (!entry || !this.hostHolds(entry.record)) break;
        this.touch(entry, touched, now);
        if (frame.phase === "ended") {
          // HL3: an interrupted turn sends no Stop or PostToolUse; the host's result ends it.
          entry.openTools.clear();
          this.setState(entry, "idle", null, now);
          // A2: an error end other than an interrupt marks the session; the hub's own
          // interrupt ends the turn with `error_during_execution`.
          const interrupted =
            frame.resultSubtype === "interrupted" ||
            (entry.hubInterrupt && frame.resultSubtype === "error_during_execution");
          if (frame.isError === true && !interrupted) this.setAlert(entry, TURN_ERROR, now);
          entry.hubInterrupt = false;
        } else {
          // A3: a new turn clears the mark and the interrupt guard.
          this.setAlert(entry, null, now);
          entry.hubInterrupt = false;
          if (entry.record.state !== "waiting") this.setState(entry, "working", null, now);
        }
        entry.lastStateHookMono = at.mono;
        entry.record.lastActivityAt = now;
        break;
      }
      case "exiting":
        this.hostEnded(sessionId, signal, touched);
        break;
      case "link_lost": {
        if (!frame.hostAlive) {
          this.hostEnded(sessionId, signal, touched);
          break;
        }
        const view = this.hostViews.get(sessionId);
        if (!view) break;
        if (entry) this.touch(entry, touched, now);
        view.linked = false;
        break;
      }
    }
    return this.finish(touched, now);
  }

  /** HL1: the host said `ready` (on every new link). */
  private hostReady(
    sessionId: string,
    frame: Extract<HostSignal["frame"], { t: "ready" }>,
    signal: HostSignal,
    touched: Map<string, Touched>,
  ): void {
    const { at } = signal;
    const now = at.wall;
    let entry = this.entries.get(sessionId);
    const isNew = entry === undefined;
    if (entry) {
      this.touch(entry, touched, now);
    } else {
      const place = this.membership.admit(frame.cwd, this.options.roots());
      if (!place) return;
      entry = this.createFromHost(sessionId, place, now);
      touched.set(sessionId, { entry, before: null, wireBefore: null, wasInRoster: false });
    }
    const view: HostView = this.hostViews.get(sessionId) ?? newHostView();
    view.held = true;
    view.linked = true;
    view.expected = false;
    view.hostPid = frame.pid;
    view.claudePid = frame.claudePid;
    view.continued = frame.origin === "continue";
    this.hostViews.set(sessionId, view);

    const { record } = entry;
    const wasLive = record.live;
    // A revived session's stored PID is its last, gone process: without the host's CLI PID
    // the first hook's PID is adopted (HL6 must not take the host's own CLI for a second one).
    if (!wasLive && frame.claudePid === null) record.pid = null;
    record.live = true;
    record.removedAt = null;
    record.endReason = null;
    entry.tombstone = null;
    entry.missCount = 0;
    entry.probeDeadCount = 0;
    if (frame.claudePid !== null && frame.claudePid !== record.pid) {
      record.pid = frame.claudePid;
      record.startedAt = Date.parse(frame.startedAt);
    }
    if (frame.origin === "launch" && (record.origin === "unknown" || record.origin === "cli")) {
      record.origin = "hub";
    }
    if (view.title !== null) record.title = view.title;
    if (frame.pending.length > 0) {
      const question = frame.pending.some((request) => request.toolName === "AskUserQuestion");
      this.setState(entry, "waiting", question ? "question" : "permission_prompt", now);
      entry.waitOwner = MAIN_AGENT;
    } else if (frame.state === "starting") {
      this.setState(entry, "idle", null, now);
    } else {
      this.setState(entry, frame.state, frame.waitingFor, now);
      if (frame.state === "waiting") entry.waitOwner = MAIN_AGENT;
    }
    entry.lastStateHookMono = at.mono;
    // HL1 repeats on every relink (restart, HL5, wake re-read): only a new or revived session
    // is activity; a state change moves `lastActivityAt` in `setState`.
    if (isNew || !wasLive) record.lastActivityAt = now;
    this.followRegistry(record);
  }

  /** HL4: the host is gone; the CLI with it (a later poll or hook may revive the session). */
  private hostEnded(sessionId: string, signal: HostSignal, touched: Map<string, Touched>): void {
    const entry = this.entries.get(sessionId);
    const view = this.hostViews.get(sessionId);
    if (entry && (entry.record.holder === "host" || view?.held)) {
      this.touch(entry, touched, signal.at.wall);
    }
    this.hostViews.delete(sessionId);
    this.writerStates.delete(sessionId);
    if (!entry || !touched.has(sessionId)) return;
    const { record } = entry;
    const now = signal.at.wall;
    const pid = record.pid ?? view?.claudePid ?? null;
    record.holder = "none";
    record.live = false;
    entry.missCount = 0;
    entry.probeDeadCount = 0;
    entry.openTools.clear();
    this.setState(entry, "asleep", null, now);
    entry.tombstone = {
      pid,
      untilMono: signal.at.mono + (this.options.endTombstoneMs ?? END_TOMBSTONE_MS),
    };
  }

  /** HL1 on an unknown session: live and idle under its project, origin set by the caller. */
  private createFromHost(
    sessionId: string,
    place: NonNullable<ReturnType<Membership["admit"]>>,
    now: number,
  ): RosterEntry {
    const activity = deriveActivity("idle", null, null, now);
    const record: SessionRecord = {
      sessionId,
      projectId: place.projectId,
      cwd: place.cwd,
      relativeCwd: place.relativeCwd,
      title: null,
      origin: "unknown",
      kind: null,
      state: "idle",
      stateSince: now,
      waitingFor: null,
      activityKind: activity.kind,
      activitySince: activity.since,
      currentTool: activity.tool,
      live: true,
      pid: null,
      backgroundId: null,
      provider: CLAUDE_PROVIDER,
      backgroundState: null,
      holder: "none",
      endReason: null,
      removedAt: null,
      firstSeenAt: now,
      startedAt: null,
      lastActivityAt: now,
      lastHookAt: null,
      alert: null,
      alertAt: null,
      warning: null,
      updatedAt: now,
    };
    const entry = newEntry(record);
    this.entries.set(sessionId, entry);
    return entry;
  }

  // --- provider plugins (FB-15) ------------------------------------------------------------

  /**
   * One report of a plugin. The session id gets the provider id as a prefix; a new session needs
   * membership (anything else leaves no trace). A `session` report is the full picture: it sets
   * `live`, `pid`, `title` and the state; an `ended` report of an unknown or not-live session is
   * ignored. Project and `cwd` are fixed at first sight.
   */
  private applyProvider(signal: ProviderSignal): Change[] {
    const { provider, report, at } = signal;
    const now = at.wall;
    const sessionId = `${provider}:${report.sessionId}`;
    const touched = new Map<string, Touched>();
    let entry = this.entries.get(sessionId);
    if (entry && entry.record.provider !== provider) return [];
    if (entry) {
      this.touch(entry, touched, now);
    } else {
      if (report.type !== "session") return [];
      const place = this.membership.admit(report.cwd, this.options.roots());
      if (!place) return [];
      entry = this.createFromProvider(sessionId, provider, place, now);
      touched.set(sessionId, { entry, before: null, wireBefore: null, wasInRoster: false });
    }
    if (report.type === "ended") {
      if (entry.record.live) this.providerGone(entry, report.state, now);
    } else {
      this.providerSession(entry, report, now);
    }
    return this.finish(touched, now);
  }

  /** The plugin is off: each of its live sessions goes asleep, like an `ended` report. */
  private applyProviderOff(signal: ProviderOffSignal): Change[] {
    const now = signal.at.wall;
    const touched = new Map<string, Touched>();
    for (const entry of this.entries.values()) {
      if (entry.record.provider !== signal.provider || !entry.record.live) continue;
      this.touch(entry, touched, now);
      this.providerGone(entry, "asleep", now);
    }
    return this.finish(touched, now);
  }

  private providerGone(entry: RosterEntry, state: "asleep" | "ended", now: number): void {
    const { record } = entry;
    record.live = false;
    this.setState(entry, state, null, now);
  }

  private providerSession(
    entry: RosterEntry,
    report: Extract<ParsedReport, { type: "session" }>,
    now: number,
  ): void {
    const { record } = entry;
    record.live = true;
    record.pid = report.pid;
    record.title = report.title;
    record.endReason = null;
    moveState(record, report.state, report.waitingFor, now);
    if (report.state !== "waiting") entry.waitOwner = null;
    const tool = report.tool;
    const derived = activityKindOf(report.state, tool);
    const kind = report.state === "working" && report.activity ? report.activity : derived.kind;
    if (kind !== record.activityKind || derived.tool !== record.currentTool) {
      record.activityKind = kind;
      record.currentTool = derived.tool;
      record.activitySince = now;
      record.lastActivityAt = now;
    }
  }

  private createFromProvider(
    sessionId: string,
    provider: string,
    place: NonNullable<ReturnType<Membership["admit"]>>,
    now: number,
  ): RosterEntry {
    const record: SessionRecord = {
      sessionId,
      provider,
      projectId: place.projectId,
      cwd: place.cwd,
      relativeCwd: place.relativeCwd,
      title: null,
      origin: "unknown",
      kind: null,
      state: "idle",
      stateSince: now,
      waitingFor: null,
      activityKind: "idle",
      activitySince: now,
      currentTool: null,
      live: true,
      pid: null,
      backgroundId: null,
      backgroundState: null,
      holder: "none",
      endReason: null,
      removedAt: null,
      firstSeenAt: now,
      startedAt: null,
      lastActivityAt: now,
      lastHookAt: null,
      alert: null,
      alertAt: null,
      warning: null,
      updatedAt: now,
    };
    const entry = newEntry(record);
    this.entries.set(sessionId, entry);
    return entry;
  }

  // --- hooks -----------------------------------------------------------------------------

  /**
   * One hook (rows H1–H15). Order: known session, else membership (an outside hook is dropped
   * with no trace) → H1/H2 for `SessionStart` → the H3/H4/H5 guards → the event's row →
   * `lastActivityAt`/`lastHookAt`/title → activity. Every admitted hook yields `hookSeen`.
   */
  private applyHook(signal: HookSignal): Change[] {
    if (signal.meta.session_id.includes(":")) return [];
    const { meta, event, at } = signal;
    const now = at.wall;
    const touched = new Map<string, Touched>();
    let entry = this.entries.get(meta.session_id);
    let created = false;
    if (entry) {
      this.touch(entry, touched, now);
    } else {
      const place =
        meta.cwd === undefined ? null : this.membership.admit(meta.cwd, this.options.roots());
      if (!place) return [];
      // H1 creates on `SessionStart`; H3 on any other hook but `SessionEnd` with a live PID.
      if (event === "SessionStart" || (event !== "SessionEnd" && this.pidAlive(signal.pid))) {
        entry = this.createFromHook(meta.session_id, place, signal);
        created = true;
        touched.set(meta.session_id, { entry, before: null, wireBefore: null, wasInRoster: false });
      }
    }
    this.lastHookAt = now;
    const pollSoon = entry ? this.hookRows(entry, signal, created) : false;
    const changes = this.finish(touched, now);
    if (pollSoon) changes.push({ kind: "pollSoon" });
    changes.push({ kind: "hookSeen", event, fields: [...signal.fields] });
    return changes;
  }

  /** H1–H15 for a session the hub knows (or just created); true when a poll is due soon. */
  private hookRows(entry: RosterEntry, signal: HookSignal, created: boolean): boolean {
    const { record } = entry;
    const { event, meta, at } = signal;
    const now = at.wall;
    const stateBefore = created ? null : record.state;
    const waitingForBefore = record.waitingFor;
    // HL6 before H1/H2: another process's hooks on a host-held session.
    if (!created && this.foreignHook(entry, signal)) return false;
    let pollSoon = false;
    if (event === "SessionStart") {
      if (!created && !record.live) {
        // H1 on a known session: a new process resumed it.
        this.startProcess(entry, signal.pid, now);
      } else if (!created && signal.pid !== null && signal.pid !== record.pid) {
        // H2: a live session under a new PID; its state is unchanged (e.g. `source=compact`).
        record.pid = signal.pid;
        record.startedAt = null;
      }
    } else {
      if (!created && !record.live) {
        const tombstoned = entry.tombstone !== null && at.mono < entry.tombstone.untilMono;
        if (event === "SessionEnd" || tombstoned || !this.pidAlive(signal.pid)) {
          // H4: a late hook of a process that is gone only marks activity.
          record.lastActivityAt = now;
          record.lastHookAt = now;
          return false;
        }
        this.startProcess(entry, signal.pid, now); // H5
      }
      pollSoon = this.hookRow(entry, signal);
    }
    // `SessionEnd` carries no title.
    const title = event === "SessionEnd" ? null : titleOf(meta.session_title);
    if (title !== null) record.title = title;
    record.lastActivityAt = now;
    record.lastHookAt = now;
    if (record.state !== stateBefore || record.waitingFor !== waitingForBefore) {
      entry.lastStateHookMono = at.mono;
    }
    this.refreshActivity(entry, now);
    this.followRegistry(record);
    return pollSoon;
  }

  /** H6–H15 on a live session; true when the row asks for a debounced poll. */
  private hookRow(entry: RosterEntry, signal: HookSignal): boolean {
    const { record } = entry;
    const { meta, at } = signal;
    const now = at.wall;
    const main = meta.agent_id === undefined;
    const owner = meta.agent_id ?? MAIN_AGENT;
    const stalePrompt =
      meta.prompt_id !== undefined && meta.prompt_id === entry.lastStoppedPromptId;
    switch (signal.event) {
      case "UserPromptSubmit": // H6
        if (!main || stalePrompt) return false;
        entry.openTools.clear();
        this.setState(entry, "working", null, now);
        this.setAlert(entry, null, now); // A3
        return false;
      case "PreToolUse": {
        if (!main) return false; // H8: subagent tools arrive with E04
        const id = meta.tool_use_id;
        if ((id !== undefined && entry.closedToolIds.has(id)) || stalePrompt) return false;
        if (id !== undefined && meta.tool_name !== undefined) {
          entry.openTools.set(id, { name: meta.tool_name, agentId: null, startedMono: at.mono });
        }
        if (meta.tool_name === "AskUserQuestion") {
          this.setState(entry, "waiting", "question", now);
          entry.waitOwner = MAIN_AGENT;
          return true;
        }
        if (record.state === "idle") this.setState(entry, "working", null, now);
        return false;
      }
      case "PostToolUse":
      case "PostToolUseFailure":
      case "PermissionDenied": {
        // H9
        const id = meta.tool_use_id;
        if (id !== undefined) {
          entry.openTools.delete(id);
          entry.closedToolIds.add(id);
        }
        if (record.state === "waiting" && entry.waitOwner === owner) {
          this.setState(entry, "working", null, now);
        }
        return false;
      }
      case "PermissionRequest": // H10
        // Claude Code also routes AskUserQuestion through PermissionRequest; it stays a question.
        this.setState(
          entry,
          "waiting",
          meta.tool_name === "AskUserQuestion" ? "question" : "permission_prompt",
          now,
        );
        entry.waitOwner = owner;
        return true;
      case "Notification": {
        const type = meta.notification_type;
        if (type === "permission_prompt" && record.state !== "waiting") {
          // H11
          this.setState(entry, "waiting", "permission_prompt", now);
          entry.waitOwner = owner;
        } else if (
          type === "idle_prompt" &&
          (record.state === "idle" || record.state === "working")
        ) {
          this.setState(entry, "idle", null, now); // H12
        }
        return true; // H13
      }
      case "Stop":
      case "StopFailure": // H14
        if (!main) return false;
        if (meta.prompt_id !== undefined) entry.lastStoppedPromptId = meta.prompt_id;
        entry.openTools.clear();
        this.setState(entry, "idle", null, now);
        // A1: hooks do not fire on interrupted turns, so a StopFailure is an error end.
        if (signal.event === "StopFailure") this.setAlert(entry, TURN_ERROR, now);
        return false;
      case "SessionEnd": // H15
        this.endProcess(entry, signal);
        return false;
      case "SubagentStart": // H16: the watchdog domain tracks it; the main session is unchanged
        return false;
      case "SubagentStop": // H17
        // Only a wait owned by that very subagent ends with it.
        if (
          meta.agent_id !== undefined &&
          record.state === "waiting" &&
          entry.waitOwner === owner
        ) {
          this.setState(entry, "working", null, now);
        }
        return false;
      case "SessionStart":
        return false;
    }
  }

  /**
   * H15: the process ended. Not live; `ended` for a clear/logout/exit reason, else `asleep`;
   * open tools and the wait go with it; the PID is tombstoned for `endTombstoneMs` (monotonic).
   * `holder` becomes `none` through `followRegistry` (not live is never held).
   */
  private endProcess(entry: RosterEntry, signal: HookSignal): void {
    const { record } = entry;
    const reason = endReasonOf(signal.meta.reason);
    const pid = record.pid ?? signal.pid;
    const now = signal.at.wall;
    record.live = false;
    this.dropUnlinkedHostView(record.sessionId);
    record.endReason = reason;
    entry.missCount = 0;
    entry.probeDeadCount = 0;
    entry.openTools.clear();
    this.setState(entry, ENDED_REASONS.has(reason) ? "ended" : "asleep", null, now);
    entry.tombstone = {
      pid,
      untilMono: signal.at.mono + (this.options.endTombstoneMs ?? END_TOMBSTONE_MS),
    };
  }

  /** H1 / H3: a session first seen through a hook, live and idle, origin unknown until a row. */
  private createFromHook(
    sessionId: string,
    place: NonNullable<ReturnType<Membership["admit"]>>,
    signal: HookSignal,
  ): RosterEntry {
    const now = signal.at.wall;
    const activity = deriveActivity("idle", null, null, now);
    const record: SessionRecord = {
      sessionId,
      projectId: place.projectId,
      cwd: place.cwd,
      relativeCwd: place.relativeCwd,
      title: null,
      origin: "unknown",
      kind: null,
      state: "idle",
      stateSince: now,
      waitingFor: null,
      activityKind: activity.kind,
      activitySince: activity.since,
      currentTool: activity.tool,
      live: true,
      pid: signal.pid,
      backgroundId: null,
      provider: CLAUDE_PROVIDER,
      backgroundState: null,
      holder: "none",
      endReason: null,
      removedAt: null,
      firstSeenAt: now,
      startedAt: null,
      lastActivityAt: now,
      lastHookAt: now,
      alert: null,
      alertAt: null,
      warning: null,
      updatedAt: now,
    };
    const entry = newEntry(record);
    this.entries.set(sessionId, entry);
    return entry;
  }

  /**
   * H1 / H5: a new process runs the session: live, idle, the header PID, a clean slate. R1:
   * the session was resumed, so a removal clears (`finish` then sends `session.added`).
   */
  private startProcess(entry: RosterEntry, pid: number | null, now: number): void {
    const { record } = entry;
    record.live = true;
    record.removedAt = null;
    if (pid !== record.pid) {
      record.pid = pid;
      record.startedAt = null;
    }
    record.endReason = null;
    entry.tombstone = null;
    entry.missCount = 0;
    entry.probeDeadCount = 0;
    entry.openTools.clear();
    this.setState(entry, "idle", null, now);
  }

  /** The shim's header PID is alive; an absent header counts as not alive. */
  private pidAlive(pid: number | null): boolean {
    return pid !== null && this.options.isAlive(pid);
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
      if (sessionId.includes(":")) continue;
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
    // P1′: a session the launcher expects takes neither origin nor title from a row.
    const view = this.hostViews.get(sessionId);
    const record: SessionRecord = {
      sessionId,
      provider: CLAUDE_PROVIDER,
      projectId: place.projectId,
      cwd: place.cwd,
      relativeCwd: place.relativeCwd,
      title: view ? view.title : titleOf(row.name),
      origin: view ? "unknown" : this.rowOrigin(row),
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
      alert: null,
      alertAt: null,
      warning: null,
      updatedAt: now,
    };
    this.followRegistry(record);
    const entry = newEntry(record);
    this.entries.set(sessionId, entry);
    touched.set(sessionId, { entry, before: null, wireBefore: null, wasInRoster: false });
  }

  /** P3: a known session that is not live is listed again (R1 clears a removal). */
  private revive(entry: RosterEntry, row: AgentRow, now: number): void {
    const { record } = entry;
    const mapped = this.mapRow(row) ?? { state: "idle" as const, waitingFor: null };
    record.live = true;
    record.removedAt = null;
    record.endReason = null;
    entry.tombstone = null;
    entry.missCount = 0;
    entry.probeDeadCount = 0;
    this.followRow(record, row);
    this.setState(entry, mapped.state, mapped.waitingFor, now);
  }

  /** P4–P8: a known live session is listed. */
  private refresh(entry: RosterEntry, row: AgentRow, signal: PollSignal, now: number): void {
    const { record } = entry;
    entry.missCount = 0;
    this.followRow(record, row);
    const polled = this.mapRow(row);
    if (!polled) return; // P8
    // P5′: the CLI reports an open AskUserQuestion as `input needed`; an open question request
    // keeps (or sets) `question`.
    const mapped =
      polled.state === "waiting" &&
      polled.waitingFor === "input_needed" &&
      this.options.hasOpenQuestion?.(record.sessionId) === true
        ? { ...polled, waitingFor: "question" as const }
        : polled;
    if (mapped.state === record.state) {
      // P5: the poll agrees; it may refine `waitingFor`.
      // `input_needed` is the CLI's coarser label for an open question; keep `question`.
      const coarser = record.waitingFor === "question" && mapped.waitingFor === "input_needed";
      if (record.state === "waiting" && mapped.waitingFor !== null && !coarser) {
        record.waitingFor = mapped.waitingFor;
      }
      return;
    }
    // P6 / P7: a poll moves state only when it started after the hook grace.
    if (signal.startedAt.mono >= entry.lastStateHookMono + this.options.hookGraceMs) {
      this.setState(entry, mapped.state, mapped.waitingFor, now);
    }
  }

  /** P4 fields: `pid`, background id and state follow each row; origin and title fill in. */
  private followRow(record: SessionRecord, row: AgentRow): void {
    const pid = row.pid ?? null;
    // A hook-created session (H1, H3) has no `startedAt` until its first row.
    if (pid !== record.pid || record.startedAt === null) {
      record.pid = pid;
      record.startedAt = row.startedAt;
    }
    record.kind = row.kind;
    record.backgroundId = row.id ?? null;
    record.backgroundState = row.state ?? null;
    // P1′: an SDK session's row `name` is random per process; a hosted session keeps its own.
    // A hub session keeps them too after a core restart, when no host view exists yet.
    if (!this.hostViews.has(record.sessionId) && record.origin !== "hub") {
      if (record.origin === "unknown") record.origin = this.rowOrigin(row);
      if (record.title === null) record.title = titleOf(row.name);
    }
    this.followRegistry(record);
  }

  /** P1 origin: `plugin` when a registry entry has the row's PID, else `background` or `cli`. */
  private rowOrigin(row: AgentRow): Origin {
    if (typeof row.pid === "number" && this.registryPids.has(row.pid)) return "plugin";
    return row.kind === "background" ? "background" : "cli";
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

  /**
   * X1 / X2: the process is gone; `ended` after a clear/logout/exit end, else `asleep`. Its
   * open tools and wait owner went with the process.
   */
  private gone(entry: RosterEntry, now: number): void {
    const { record } = entry;
    record.live = false;
    this.dropUnlinkedHostView(record.sessionId);
    record.holder = "none";
    entry.missCount = 0;
    entry.probeDeadCount = 0;
    entry.openTools.clear();
    const ended = record.endReason !== null && ENDED_REASONS.has(record.endReason);
    this.setState(entry, ended ? "ended" : "asleep", null, now);
  }

  /**
   * Sets state (moving `stateSince` and `lastActivityAt` on a change) and the activity.
   * Leaving `waiting` clears `waitOwner`. R1: going from idle, asleep or ended to working or
   * waiting (by any row) clears a removal, since the session was taken up again.
   */
  private setState(
    entry: RosterEntry,
    state: SessionState,
    waitingFor: string | null,
    now: number,
  ): void {
    moveState(entry.record, state, waitingFor, now);
    if (state !== "waiting") entry.waitOwner = null;
    this.refreshActivity(entry, now);
  }

  /** Activity from `state` and the most recently started open main-agent tool (AD-16). */
  private refreshActivity(entry: RosterEntry, now: number): void {
    const { record } = entry;
    let tool: OpenTool | null = null;
    for (const open of entry.openTools.values()) {
      if (open.agentId !== null) continue;
      if (tool === null || open.startedMono >= tool.startedMono) tool = open;
    }
    const activity = deriveActivity(
      record.state,
      tool?.name ?? null,
      { kind: record.activityKind, tool: record.currentTool, since: record.activitySince },
      now,
    );
    record.activityKind = activity.kind;
    record.currentTool = activity.tool;
    record.activitySince = activity.since;
  }

  /** Rows A1–A3 (AD-58): the session's mark, set with its time or cleared. */
  private setAlert(entry: RosterEntry, alert: string | null, now: number): void {
    const { record } = entry;
    if (record.alert === alert) return;
    record.alert = alert;
    record.alertAt = alert === null ? null : now;
  }

  // --- changes ---------------------------------------------------------------------------

  private touch(entry: RosterEntry, touched: Map<string, Touched>, now: number): void {
    const { sessionId } = entry.record;
    if (touched.has(sessionId)) return;
    touched.set(sessionId, {
      entry,
      before: JSON.stringify(entry.record),
      wireBefore: JSON.stringify(this.wire(entry.record)),
      wasInRoster: this.inRoster(entry.record, now),
    });
  }

  /**
   * One change per session whose record changed. Events only for roster sessions: entering
   * the roster is `added` (discovered, un-removed by R1, or back inside the window), staying
   * in it with another wire object is `updated`. Removed sessions are written but never
   * evented until R1 clears the flag.
   */
  private finish(touched: Map<string, Touched>, now: number): Change[] {
    const changes: Change[] = [];
    for (const { entry, before, wireBefore, wasInRoster } of touched.values()) {
      const { record } = entry;
      record.warning = this.warningOf(record);
      const session = this.wire(record);
      // A change of `steer` alone (e.g. the host link dropped) is still a wire change.
      if (
        before !== null &&
        JSON.stringify(record) === before &&
        JSON.stringify(session) === wireBefore
      ) {
        continue;
      }
      record.updatedAt = now;
      const isIn = this.inRoster(record, now);
      let event: "added" | "updated" | "none" = "none";
      if (isIn && !wasInRoster) event = "added";
      else if (isIn && JSON.stringify(session) !== wireBefore) event = "updated";
      changes.push({ kind: "session", record: { ...record }, session, event });
    }
    return changes;
  }
}

/**
 * R1 and the state fields of `setState`: a move from idle, asleep or ended to working or
 * waiting clears a removal; `stateSince` and `lastActivityAt` move on a change; `waitingFor`
 * is kept only while waiting.
 */
export function moveState(
  record: SessionRecord,
  state: SessionState,
  waitingFor: string | null,
  now: number,
): void {
  if (RESTING_STATES.has(record.state) && WORKING_STATES.has(state)) record.removedAt = null;
  if (record.state !== state) {
    record.state = state;
    record.stateSince = now;
    record.lastActivityAt = now;
  }
  record.waitingFor = state === "waiting" ? waitingFor : null;
}

/** What the router says about a session of a configured provider plugin (FB-15). */
export const WATCH_ONLY: SteerCapabilities = {
  message: false,
  interrupt: false,
  continue: false,
  stop: false,
  reason: "watch_only",
};

/** A host view before HL1: nothing expected, held or linked. */
function newHostView(): HostView {
  return {
    expected: false,
    held: false,
    linked: false,
    title: null,
    projectId: null,
    hostPid: null,
    claudePid: null,
    continued: false,
    secondWriterPid: null,
    secondWriterAtMono: Number.NEGATIVE_INFINITY,
  };
}

function newEntry(record: SessionRecord): RosterEntry {
  return {
    record,
    missCount: 0,
    probeDeadCount: 0,
    lastStateHookMono: Number.NEGATIVE_INFINITY,
    tombstone: null,
    openTools: new Map(),
    closedToolIds: new RecentIds(),
    waitOwner: null,
    lastStoppedPromptId: null,
    hubInterrupt: false,
  };
}
