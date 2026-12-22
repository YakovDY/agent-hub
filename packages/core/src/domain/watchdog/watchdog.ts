/**
 * The generic subagent watchdog (E04 AD-61 to AD-70, FB-49 AD-108): the subagent store, the
 * silence clock (pausing while a subagent waits for the user, restarting at core start and
 * wake), the states `running -> silent -> flagged_stuck -> running`, `longRunning` (a field,
 * never a state), silence episodes, the flag, the status ask with its daily cap, the false-alarm
 * mark, the `watchdog_events` log, the commit and the events, the prune, the boot and the tick
 * timer. It knows no provider: signs of life are facts a provider reports.
 *
 * `SubagentPort` is the in-process surface a provider's signs half drives it through. Its methods
 * are named and shaped after the v2 provider API (P4 will replace the in-process calls with the
 * envelope):
 * - `track` / `reopen` / `link` / `finish` / `openTool` / `closeTool` / `waitForUser` /
 *   `endWait` / `setActivity` mirror `subagent.upsert` (a new subagent, a state running again,
 *   shape and parent, finished with an end reason, the open tool, waiting for the user).
 * - `sign` and `cpu` mirror `subagent.sign` (`{event|output}` and `{cpu, toolBusy}`).
 * - `endSession` mirrors `session.ended` for the session's subagents.
 * - the `message` option mirrors op `session.message {origin: "watchdog"}`, the `parent` option
 *   the `turn.*` facts the ask rule reads.
 * Deviations from v2 (a batch handle carrying the time and the changed set, `transcriptPath` as an
 * opaque provider column, synchronous calls) are listed in `docs/decisions.md` (FB-49 P3b).
 *
 * Each provider entry point opens one `WatchdogBatch` (`begin`), makes its port calls and closes it
 * with `end`: one evaluation and one commit, as before the split.
 *
 * Content rule (AD-18): rows and logs hold ids, type, shape, states, times and the open tool's
 * id and name. No `background_tasks` description, tool input, prompt text or trace content.
 */
import {
  type AskReason,
  AttentionEventData,
  ErrorCodes,
  type EventEnvelope,
  EventTypes,
  type SubagentCounts,
  type SubagentEndReason,
  type SubagentEpisode,
  type SubagentShape,
  type SubagentState,
  type SubagentSummary,
  toTime,
} from "@agent-hub/contract";
import { ulid } from "ulid";
import type { EventBus } from "../../events/bus.ts";
import type { Logger } from "../../log.ts";
import { inTransaction } from "../../store/commands.ts";
import type { Db } from "../../store/db.ts";
import { RETENTION } from "../../store/retention.ts";
import type { SessionRecord } from "../../store/sessions.ts";
import { loadSubagents, type SubagentRow, upsertSubagent } from "../../store/subagents.ts";
import {
  episodeFlagState,
  insertWatchdogEvent,
  loadEpisodes,
  type StoredEpisode,
  type WatchdogEventKind,
  type WatchdogEventRow,
} from "../../store/watchdog-events.ts";
import { activityKindOf } from "../activity.ts";
import { type Clock, systemClock, systemTimers, type Timers } from "../clock.ts";
import type { AskMetricsApi } from "../metrics/asks.ts";
import type { FalseAlarmMetricsApi } from "../metrics/false-alarms.ts";
import type { SilenceEpisodesApi, SilenceOrigin } from "../metrics/silence.ts";
import type { Roster } from "../roster.ts";
import { toLogEntry } from "./log-entry.ts";
import {
  type AskDecision,
  type AskSteer,
  askDecision,
  askText,
  countsOf,
  DEFAULT_WATCHDOG_CONFIG,
  flagReasonOf,
  silenceTarget,
  type WatchdogConfig,
} from "./model.ts";

/** The watchdog tick: a provider's meta reads and trace `stat`s and the silence evaluation run this often. */
export const WATCHDOG_TICK_MS = 10_000;

interface OpenTool {
  name: string;
  /** Wall ms. */
  since: number;
}

interface Activity {
  kind: string;
  since: number;
  tool: string | null;
}

/** One silence episode. */
interface Episode {
  episodeId: string;
  silentSince: number;
  /** An ask (automatic or manual) went in this episode. */
  askedAt: number | null;
  /** Why the automatic ask was skipped (once per episode). */
  askSkipped: AskReason | null;
  flaggedAt: number | null;
  flagReason: "no_output" | "tool_no_cpu" | null;
  endedAt: number | null;
  /** How it ended; null while open. */
  outcome: "recovered" | "finished" | "reset" | null;
  /** The user's false-alarm mark (the store's last `false_alarm*` row of the episode wins). */
  falseAlarm: boolean;
}

/**
 * One tracked subagent: the stored row plus what lives in memory only. A provider holds it as an
 * opaque handle: it reads, and changes it only through `SubagentPort` calls.
 */
export interface Tracked {
  row: SubagentRow;
  /** Open tool calls of the subagent itself, by `tool_use_id` (insertion order = start order). */
  openTools: Map<string, OpenTool>;
  activity: Activity;
  /** Monotonic ms of the last sign of life (the silence clock, AD-64). */
  lastSignMono: number;
  /** The open or last silence episode. */
  episode: Episode | null;
  /** The open `subagent.silence` metric row; null once closed (flag, clear, finish, reset). */
  metricId: number | null;
  /** An own `PermissionRequest` is unresolved (the pause of AD-64). */
  permissionOpen: boolean;
  /** Its E03 request was seen open; its resolution ends the pause too (AD-64). */
  seenWait: boolean;
  /** Paused now: own permission prompt or an open E03 request of its own. */
  paused: boolean;
  /** The last CPU sample credited growth to its own open tool. */
  cpuActive: boolean;
  /** Tool calls already logged `long_running`. */
  longLogged: Set<string>;
  /** An ask of this subagent is being sent (the one-ask-per-episode guard). */
  askInFlight: boolean;
  /** Set by a core start or wake reconcile, cleared at the first real sign of life. */
  afterReconcile: boolean;
}

/** What a send gave back (the router-backed sender's outcome). */
export type AskOutcome =
  | { ok: true; delivery: "host" | "plugin"; messageId: string | null }
  | {
      ok: false;
      status: number;
      code: string;
      message: string;
      details?: Record<string, unknown>;
    };

/** What `markFalseAlarm` gives back. */
export type MarkOutcome =
  | { ok: true; episodeId: string; falseAlarm: boolean }
  | { ok: false; status: number; code: string; message?: string };

/** One provider entry point: the time it runs at and the subagents and sessions it changed. */
export interface WatchdogBatch {
  wall: number;
  mono: number;
  dirty: Set<Tracked>;
  sessions: Set<string>;
}

/** The facts about a subagent's parent session the ask rule reads (~ v2 `turn.*`). */
export interface ParentFacts {
  /** The main agent's last turn ended and nothing came since. */
  turnEnded: boolean;
  /** The main agent has an open subagent call (it is blocked inside it). */
  openAgentCall: boolean;
}

/** A new subagent (~ v2 `subagent.upsert`, first sight). */
export interface TrackInit {
  sessionId: string;
  agentId: string;
  projectId: string;
  agentType: string;
  shape: SubagentShape;
  parentToolUseId: string | null;
  /** An opaque provider column until P4 moves it to plugin storage. */
  transcriptPath: string | null;
}

/** The surface a provider's signs half drives the watchdog through (see the file header). */
export interface SubagentPort {
  begin(wall: number, mono: number): WatchdogBatch;
  /** One evaluation of the changed subagents (unless `evaluate` is false), then one commit. */
  end(batch: WatchdogBatch, options: { evaluate: boolean }): void;
  track(batch: WatchdogBatch, init: TrackInit): Tracked;
  reopen(batch: WatchdogBatch, t: Tracked, options: { activity: boolean }): void;
  link(t: Tracked, link: { shape: SubagentShape; parentToolUseId: string | null }): void;
  finish(batch: WatchdogBatch, t: Tracked, reason: SubagentEndReason, force?: boolean): void;
  openTool(batch: WatchdogBatch, t: Tracked, toolUseId: string, name: string): void;
  closeTool(batch: WatchdogBatch, t: Tracked, toolUseId: string): void;
  /** Mirrors the most recently started open tool into the row. */
  syncOpenTool(t: Tracked): void;
  /** Own permission prompt open (with the tool shown as activity) or closed. */
  waitForUser(batch: WatchdogBatch, t: Tracked, open: boolean, tool?: string | null): void;
  endWait(batch: WatchdogBatch, t: Tracked): void;
  setActivity(
    batch: WatchdogBatch,
    t: Tracked,
    state: "working" | "waiting",
    tool: string | null,
  ): void;
  /** `subagent.sign {event|output}`: the clock restarts, an open episode ends `recovered`. */
  sign(batch: WatchdogBatch, t: Tracked): void;
  /** `subagent.sign {cpu, toolBusy}`: a sign when busy; `cpuActive` follows. */
  cpu(batch: WatchdogBatch, t: Tracked, busy: boolean): void;
  /** `session.ended`: every running subagent of the session ends `session_gone`. */
  endSession(batch: WatchdogBatch, sessionId: string): void;
  restartClock(batch: WatchdogBatch, t: Tracked): void;
  /** The parent changed: the `ask` of the session's silent or flagged subagents is re-published. */
  askChanged(batch: WatchdogBatch, sessionId: string): void;
  log(
    t: Tracked,
    kind: WatchdogEventKind,
    at: number,
    fields?: {
      episodeId?: string | null;
      from?: SubagentState | null;
      to?: SubagentState | null;
      reason?: string | null;
      detail?: WatchdogEventRow["detail"];
    },
  ): void;
  republish(sessionId: string): void;
  get(sessionId: string, agentId: string): Tracked | undefined;
  of(sessionId: string): Tracked[];
  /** Every subagent not finished, in start-tracking order. */
  running(): Tracked[];
  /** Every tracked subagent grouped by session (a snapshot). */
  bySession(): Map<string, Tracked[]>;
}

/** What the API talks to (routes, snapshot, commands). */
export interface WatchdogApi {
  counts(sessionId: string): SubagentCounts;
  summaries(now: number): SubagentSummary[];
  republish(sessionId: string): void;
  askStatus(sessionId: string, agentId: string): Promise<AskOutcome>;
  markFalseAlarm(
    sessionId: string,
    agentId: string,
    episodeId: string,
    value: boolean,
    /** A promise where another watchdog takes the mark (FB-83 reported subagents). */
  ): MarkOutcome | Promise<MarkOutcome>;
}

export interface WatchdogCoreOptions {
  db: Db;
  bus: EventBus;
  log: Logger;
  roster: Roster;
  clock?: Clock;
  timers?: Timers;
  /** The tick interval; `WATCHDOG_TICK_MS` unless a test shortens it. */
  tickMs?: number;
  /** Thresholds (`watchdog*` config keys); the defaults when absent. */
  config?: WatchdogConfig;
  /** The silence metric writer (`metrics.silence`); no metric rows when absent. */
  silence?: SilenceEpisodesApi;
  /** The status ask writer (`metrics.asks`); no ask metric rows and no daily count when absent. */
  asks?: AskMetricsApi;
  /** The false-alarm mark writer (`metrics.falseAlarms`); no metric rows when absent. */
  falseAlarms?: FalseAlarmMetricsApi;
  /**
   * Sends the fixed ask text to a session with origin `watchdog` (~ op `session.message`);
   * every ask is refused `channel_failed` when absent.
   */
  message?: (message: {
    sessionId: string;
    text: string;
    origin: "watchdog";
  }) => Promise<AskOutcome>;
  /** The parent session's turn facts; none known when absent. */
  parent?: (sessionId: string) => ParentFacts;
  /** `subagentKey`s of subagents with an open E03 request of their own (AD-64 pause). */
  openAgentWaits?: () => ReadonlySet<string>;
  /** Id source for `epi_` and `wdg_` ids (tests). */
  newId?: (prefix: "epi" | "wdg") => string;
  /** The provider's per-tick reads (meta, trace growth), after the prune and before the evaluation. */
  onTick?: (batch: WatchdogBatch) => void;
  /** A subagent's permission pause ended at `at`. */
  onWaitEnded?: (t: Tracked, at: number) => void;
  /** A subagent finished at `at` (its open tools end with it). */
  onFinished?: (t: Tracked, at: number) => void;
  /** The core forgot a session: the provider drops what it keeps per session. */
  onSessionDropped?: (sessionId: string) => void;
  /** Session ids the provider keeps memory for, so the prune sees them. */
  extraSessionIds?: () => Iterable<string>;
  /**
   * FB-49 P12: the sessions this instance serves; `boot` loads only their stored subagents. Absent:
   * all of them (one instance serves every session).
   */
  owns?: (sessionId: string) => boolean;
  /**
   * FB-49 P12: narrows the router's `steer` of a session for the status ask (a plugin that does
   * not declare `message` has no ask channel). Absent: the roster's `steer` as it is.
   */
  steer?: (sessionId: string, steer: AskSteer) => AskSteer;
  /**
   * FB-49 P12: whether the silence clock of a subagent runs. False: the subagent is shown but
   * never silent or flagged (no watchdog declared, or a tool open with no `cpu` sign: time in a
   * tool alone never counts, AD-65). Absent: always true.
   */
  watches?: (t: Tracked) => boolean;
  /** FB-49 P12: `false` leaves the silence metrics' orphan sweep to another instance. */
  closesOrphans?: boolean;
}

const NO_WAITS: ReadonlySet<string> = new Set();

const NO_PARENT: ParentFacts = { turnEnded: false, openAgentCall: false };

/** Queued log rows kept while the store fails. */
const LOG_QUEUE_MAX = 1000;

/** How often `tick()` prunes memory the store and the roster no longer hold (monotonic ms). */
const PRUNE_EVERY_MS = 5 * 60_000;

const keyOf = (sessionId: string, agentId: string): string => `${sessionId}\u0000${agentId}`;

/** The key `openAgentWaits` returns for a subagent. */
export const subagentKey = keyOf;

export class SubagentWatchdog implements SubagentPort, WatchdogApi {
  private readonly options: WatchdogCoreOptions;
  private readonly clock: Clock;
  private readonly timers: Timers;
  private readonly tracked = new Map<string, Tracked>();
  private readonly sessionsOf = new Map<string, Map<string, Tracked>>();
  /** The last published summary per subagent (JSON), so an unchanged one is not evented again. */
  private readonly published = new Map<string, string>();
  /** The last published counts per session (JSON). */
  private readonly publishedCounts = new Map<string, string>();
  private readonly config: WatchdogConfig;
  /** Log rows written with the next commit (kept when a write fails). */
  private readonly logQueue: WatchdogEventRow[] = [];
  /** Automatic asks being sent now (their daily cap slots are reserved). */
  private capReserved = 0;
  private timer: unknown = null;
  private stopped = true;
  /** Monotonic time of the last prune; null until the first tick. */
  private lastPruneMono: number | null = null;

  constructor(options: WatchdogCoreOptions) {
    this.options = options;
    this.clock = options.clock ?? systemClock;
    this.timers = options.timers ?? systemTimers;
    this.config = options.config ?? DEFAULT_WATCHDOG_CONFIG;
    // The E03 request's own events end the pause at once, also when it opens and resolves
    // between two ticks (AD-64).
    options.bus.subscribe((event) => this.onBusEvent(event));
  }

  // ---- batches -----------------------------------------------------------------------------

  begin(wall: number, mono: number): WatchdogBatch {
    return { wall, mono, dirty: new Set(), sessions: new Set() };
  }

  end(batch: WatchdogBatch, options: { evaluate: boolean }): void {
    if (options.evaluate) this.evaluate(batch.dirty, batch.mono, batch.wall);
    this.commit(batch.dirty, batch.sessions, batch.wall);
  }

  /** `attention.opened` of a subagent's request pauses it; `attention.resolved` ends the pause. */
  private onBusEvent(event: EventEnvelope): void {
    if (event.type !== EventTypes.attentionOpened && event.type !== EventTypes.attentionResolved) {
      return;
    }
    const parsed = AttentionEventData.safeParse(event.data);
    if (!parsed.success || parsed.data.attention.agentId === null) return;
    const { sessionId, agentId } = parsed.data.attention;
    const t = this.get(sessionId, agentId);
    if (!t || t.row.state === "finished") return;
    try {
      const batch = this.begin(this.clock.wall(), this.clock.mono());
      if (event.type === EventTypes.attentionOpened) t.seenWait = true;
      else this.endWait(batch, t);
      batch.dirty.add(t);
      batch.sessions.add(sessionId);
      this.end(batch, { evaluate: true });
    } catch (error) {
      this.options.log.error("subagent_wait_failed", { name: errorName(error) });
    }
  }

  /**
   * Ends the permission pause of one subagent (the user's answer, or the session's roster record
   * leaving `waiting`): the approved tool's process can start only now, so the provider is told
   * (`onWaitEnded`) for its CPU attribution.
   */
  endWait(batch: WatchdogBatch, t: Tracked): void {
    this.mark(batch, t);
    t.permissionOpen = false;
    t.seenWait = false;
    this.options.onWaitEnded?.(t, batch.wall);
  }

  // ---- boot, timer -------------------------------------------------------------------------

  /** Loads the stored subagents (core start, before any hook). Throws on a store error. */
  boot(): void {
    const episodes = loadEpisodes(this.options.db);
    const mono = this.clock.mono();
    const claimed = new Set<number>();
    for (const row of loadSubagents(this.options.db)) {
      if (this.options.owns && !this.options.owns(row.sessionId)) continue;
      const tool = row.openToolName;
      const since = row.openToolStartedAt;
      const openTools = new Map<string, OpenTool>();
      if (row.state !== "finished" && tool !== null && since !== null) {
        openTools.set(row.openToolUseId ?? "", { name: tool, since });
      }
      const episode = episodeOf(row, episodes.get(keyOf(row.sessionId, row.agentId)));
      const open = row.state === "finished" || tool === null ? null : tool;
      const kind = activityKindOf("working", open);
      this.add({
        row,
        openTools,
        activity: {
          kind: kind.kind,
          since:
            since ?? (row.state === "finished" ? (row.endedAt ?? row.lastSignAt) : row.lastSignAt),
          tool: kind.tool,
        },
        lastSignMono: mono,
        episode,
        metricId: this.claimMetric(row, claimed),
        // A restart while the session waits on a permission prompt keeps the subagent paused.
        permissionOpen: row.state !== "finished" && this.waitingOnPermission(row.sessionId),
        seenWait: false,
        paused: false,
        cpuActive: false,
        longLogged: new Set(
          row.longRunningAt !== null && row.openToolUseId !== null ? [row.openToolUseId] : [],
        ),
        askInFlight: false,
        afterReconcile: false,
      });
      const t = this.get(row.sessionId, row.agentId);
      if (t) this.published.set(keyOf(row.sessionId, row.agentId), JSON.stringify(this.summary(t)));
    }
    for (const sessionId of this.sessionsOf.keys()) {
      this.publishedCounts.set(sessionId, JSON.stringify(this.counts(sessionId)));
    }
    // A metric row no stored silent subagent claims would stay open forever (AD-68).
    if (this.options.closesOrphans !== false) {
      this.options.silence?.closeOrphans(claimed, this.clock.wall());
    }
    // FB-59: counts only, so a missing sidebar line can be told from a missing load.
    this.options.log.info("subagents_loaded", {
      subagents: this.tracked.size,
      sessions: this.sessionsOf.size,
    });
  }

  /** The session's roster record is `waiting` on a permission prompt now. */
  private waitingOnPermission(sessionId: string): boolean {
    const record = this.options.roster.entry(sessionId)?.record;
    return record?.state === "waiting" && record.waitingFor === "permission_prompt";
  }

  /** Starts the tick. */
  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.schedule();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
  }

  private schedule(): void {
    this.timer = this.timers.set(() => {
      if (this.stopped) return;
      try {
        this.tick();
      } catch (error) {
        this.options.log.error("subagent_tick_failed", { name: errorName(error) });
      }
      if (!this.stopped) this.schedule();
    }, this.options.tickMs ?? WATCHDOG_TICK_MS);
  }

  /** `Session.subagentCounts` for the wire session (zeros when it has none). */
  counts(sessionId: string): SubagentCounts {
    const subagents = this.sessionsOf.get(sessionId);
    return countsOf([...(subagents?.values() ?? [])].map((t) => t.row.state));
  }

  /** Every tracked subagent of the sessions in the roster window at `now`. */
  summaries(now: number): SubagentSummary[] {
    const out: Tracked[] = [];
    for (const [sessionId, subagents] of this.sessionsOf) {
      if (!this.options.roster.isInRoster(sessionId, now)) continue;
      out.push(...subagents.values());
    }
    out.sort(
      (a, b) =>
        a.row.startedAt - b.row.startedAt ||
        (a.row.agentId < b.row.agentId ? -1 : a.row.agentId > b.row.agentId ? 1 : 0),
    );
    return out.map((t) => this.summary(t));
  }

  /**
   * FB-59: sends `subagent.updated` for every tracked subagent of a session that just entered
   * the roster (`session.added`). A client drops a session's subagents on `session.removed`, and
   * none is published while the session is out of the roster, so without this a returning
   * session shows no subagents until the client reloads. Finished ones are included.
   */
  republish(sessionId: string): void {
    for (const t of [...this.of(sessionId)].sort((a, b) => a.row.startedAt - b.row.startedAt)) {
      this.options.bus.publish(EventTypes.subagentUpdated, { subagent: this.summary(t) });
    }
  }

  /**
   * Every tick: the provider's reads (`onTick`), then the silence clock of every running subagent
   * is evaluated.
   */
  tick(): void {
    const wall = this.clock.wall();
    const mono = this.clock.mono();
    const batch = this.begin(wall, mono);
    if (this.lastPruneMono === null || mono - this.lastPruneMono >= PRUNE_EVERY_MS) {
      this.lastPruneMono = mono;
      this.prune(wall);
    }
    this.options.onTick?.(batch);
    for (const t of this.tracked.values()) {
      if (t.row.state === "finished") continue;
      batch.dirty.add(t);
      batch.sessions.add(t.row.sessionId);
    }
    this.end(batch, { evaluate: true });
  }

  // ---- port: subagents ---------------------------------------------------------------------

  track(batch: WatchdogBatch, init: TrackInit): Tracked {
    const now = batch.wall;
    const row: SubagentRow = {
      sessionId: init.sessionId,
      agentId: init.agentId,
      projectId: init.projectId,
      agentType: init.agentType,
      shape: init.shape,
      parentToolUseId: init.parentToolUseId,
      state: "running",
      startedAt: now,
      endedAt: null,
      endReason: null,
      lastSignAt: now,
      silentSince: null,
      episodeId: null,
      flaggedAt: null,
      flagReason: null,
      askedAt: null,
      longRunningAt: null,
      openToolUseId: null,
      openToolName: null,
      openToolStartedAt: null,
      transcriptPath: init.transcriptPath,
    };
    const t: Tracked = {
      row,
      openTools: new Map(),
      activity: { kind: "thinking", since: now, tool: null },
      lastSignMono: batch.mono,
      episode: null,
      metricId: null,
      permissionOpen: false,
      seenWait: false,
      paused: false,
      cpuActive: false,
      longLogged: new Set(),
      askInFlight: false,
      afterReconcile: false,
    };
    this.add(t);
    this.options.log.info("subagent_tracked", { sessionId: row.sessionId, agentId: row.agentId });
    this.log(t, "tracked", now, { to: "running" });
    batch.dirty.add(t);
    return t;
  }

  /** A repeated start or a later hook of a finished subagent: a reopen of its row. */
  reopen(batch: WatchdogBatch, t: Tracked, options: { activity: boolean }): void {
    this.mark(batch, t);
    t.row.state = "running";
    t.row.endedAt = null;
    t.row.endReason = null;
    if (options.activity) this.setActivity(batch, t, "working", null);
    this.options.log.info("subagent_reopened", {
      sessionId: t.row.sessionId,
      agentId: t.row.agentId,
    });
    this.log(t, "reopened", batch.wall, { from: "finished", to: "running" });
  }

  link(t: Tracked, link: { shape: SubagentShape; parentToolUseId: string | null }): void {
    t.row.shape = link.shape;
    t.row.parentToolUseId = link.parentToolUseId;
  }

  openTool(batch: WatchdogBatch, t: Tracked, toolUseId: string, name: string): void {
    t.openTools.set(toolUseId, { name, since: batch.wall });
    this.mark(batch, t);
  }

  closeTool(batch: WatchdogBatch, t: Tracked, toolUseId: string): void {
    t.openTools.delete(toolUseId);
    this.mark(batch, t);
  }

  waitForUser(batch: WatchdogBatch, t: Tracked, open: boolean, tool: string | null = null): void {
    this.mark(batch, t);
    t.permissionOpen = open;
    if (open) this.setActivity(batch, t, "waiting", tool);
  }

  setActivity(
    batch: WatchdogBatch,
    t: Tracked,
    state: "working" | "waiting",
    tool: string | null,
  ): void {
    this.mark(batch, t);
    this.activityAt(t, state, tool, batch.wall);
  }

  sign(batch: WatchdogBatch, t: Tracked): void {
    this.mark(batch, t);
    this.signAt(t, batch.wall, batch.mono);
  }

  cpu(batch: WatchdogBatch, t: Tracked, busy: boolean): void {
    this.mark(batch, t);
    if (busy) this.sign(batch, t);
    t.cpuActive = busy;
  }

  restartClock(batch: WatchdogBatch, t: Tracked): void {
    this.mark(batch, t);
    this.restartClockAt(t, batch.wall, batch.mono);
  }

  askChanged(batch: WatchdogBatch, sessionId: string): void {
    this.markAskDirty(sessionId, batch.dirty);
  }

  endSession(batch: WatchdogBatch, sessionId: string): void {
    for (const t of this.of(sessionId)) {
      if (t.row.state === "finished") continue;
      this.finishAt(t, "session_gone", batch.wall);
      batch.dirty.add(t);
      batch.sessions.add(sessionId);
    }
  }

  finish(batch: WatchdogBatch, t: Tracked, reason: SubagentEndReason, force = false): void {
    this.mark(batch, t);
    this.finishAt(t, reason, batch.wall, force);
  }

  /** A port call that changes a subagent marks it (and its session) for the batch's commit. */
  private mark(batch: WatchdogBatch, t: Tracked): void {
    batch.dirty.add(t);
    batch.sessions.add(t.row.sessionId);
  }

  // ---- silence (AD-63 to AD-65) ----------------------------------------------------------------

  /** The open `subagent.silence` row of a stored silent row, never one already given out. */
  private claimMetric(row: SubagentRow, claimed: Set<number>): number | null {
    if ((row.state !== "silent" && row.state !== "status_asked") || row.silentSince === null) {
      return null;
    }
    const id = this.options.silence?.findOpen(row.sessionId, row.silentSince, claimed) ?? null;
    if (id !== null) claimed.add(id);
    return id;
  }

  /** `subagentKey`s of subagents with an open E03 request of their own. */
  private waits(): ReadonlySet<string> {
    if (this.tracked.size === 0 || !this.options.openAgentWaits) return NO_WAITS;
    return this.options.openAgentWaits();
  }

  /** Evaluates the pause, the silence clock and `longRunning` of each subagent. */
  private evaluate(subagents: Iterable<Tracked>, mono: number, wall: number): void {
    const waits = this.waits();
    for (const t of subagents) this.evaluateOne(t, mono, wall, waits);
  }

  private evaluateOne(t: Tracked, mono: number, wall: number, waits: ReadonlySet<string>): void {
    if (t.row.state === "finished") return;
    // Waiting for the user is not silence (AD-64): its own prompt, or an open E03 request of its
    // own. Both ends of the pause are signs of life, so a long wait never becomes an instant flag.
    // The E03 request's resolution ends the pause even when the own PermissionRequest hook set
    // `permissionOpen` too (an approved tool that then hangs must still be flagged).
    if (waits.has(keyOf(t.row.sessionId, t.row.agentId))) t.seenWait = true;
    else if (t.seenWait) {
      t.seenWait = false;
      t.permissionOpen = false;
    }
    const paused = t.permissionOpen || t.seenWait;
    if (paused !== t.paused) {
      t.paused = paused;
      this.signAt(t, wall, mono);
      this.activityAt(t, paused ? "waiting" : "working", t.row.openToolName, wall);
    }
    if (!paused && (this.options.watches?.(t) ?? true)) this.silence(t, mono, wall);
    this.longRunning(t, wall);
  }

  private silence(t: Tracked, mono: number, wall: number): void {
    const state = t.row.state;
    const target = silenceTarget(state, mono - t.lastSignMono, this.config);
    if (target === "running" || state === "flagged_stuck") return;
    if (state === "running") this.openEpisode(t, wall);
    if (target === "flagged_stuck") {
      // The last chance of the automatic ask is gone with the flag: it is sent or skipped now.
      this.autoAsk(t, mono, wall, true);
      this.flag(t, wall);
      return;
    }
    this.autoAsk(t, mono, wall, false);
  }

  /** Silence starts at the last sign of life; the row is written when it is detected. */
  private openEpisode(t: Tracked, wall: number): void {
    const silentSince = t.row.lastSignAt;
    const episodeId = this.newId("epi");
    t.episode = {
      episodeId,
      silentSince,
      askedAt: null,
      askSkipped: null,
      flaggedAt: null,
      flagReason: null,
      endedAt: null,
      outcome: null,
      falseAlarm: false,
    };
    t.row.askedAt = null;
    t.row.state = "silent";
    t.row.silentSince = silentSince;
    t.row.episodeId = episodeId;
    t.row.flaggedAt = null;
    t.row.flagReason = null;
    t.metricId = this.options.silence?.open(t.row.sessionId, t.row.projectId, silentSince) ?? null;
    this.log(t, "silence_start", wall, {
      episodeId,
      from: "running",
      to: "silent",
      detail: { silentSince },
    });
  }

  /** `tool_no_cpu` when a tool call is open (the flag names it), else `no_output`. */
  private flag(t: Tracked, wall: number): void {
    const episode = t.episode;
    if (!episode) return;
    const from = t.row.state;
    const reason = flagReasonOf(t.openTools.size > 0);
    episode.flaggedAt = wall;
    episode.flagReason = reason;
    t.row.state = "flagged_stuck";
    t.row.flaggedAt = wall;
    t.row.flagReason = reason;
    this.closeMetric(t, wall, "flagged");
    this.log(t, "flagged", wall, {
      episodeId: episode.episodeId,
      from,
      to: "flagged_stuck",
      reason,
      detail: { tool: t.row.openToolName },
    });
  }

  /** A sign of life: the clock restarts, and an open silence episode ends `recovered`. */
  private signAt(t: Tracked, wall: number, mono: number): void {
    t.afterReconcile = false;
    t.row.lastSignAt = wall;
    if (mono > t.lastSignMono) t.lastSignMono = mono;
    const state = t.row.state;
    if (state === "silent" || state === "status_asked" || state === "flagged_stuck") {
      this.endEpisode(t, wall, "recovered", "cleared");
    }
  }

  /** Core start and wake: the clock restarts and an open episode ends `reset` (AD-64). */
  private restartClockAt(t: Tracked, wall: number, mono: number): void {
    t.row.lastSignAt = wall;
    t.lastSignMono = mono;
    t.cpuActive = false;
    // The first silence after this gets no automatic ask (a hook of its own clears it).
    t.afterReconcile = true;
    const state = t.row.state;
    if (state === "silent" || state === "status_asked" || state === "flagged_stuck") {
      this.endEpisode(t, wall, "reset", "reset");
    }
  }

  private endEpisode(
    t: Tracked,
    at: number,
    outcome: "recovered" | "reset",
    kind: "cleared" | "reset",
  ): void {
    const episode = t.episode;
    const from = t.row.state;
    t.row.state = "running";
    t.row.silentSince = null;
    if (episode && episode.outcome === null) {
      episode.endedAt = at;
      episode.outcome = outcome;
      this.closeMetric(t, at, outcome);
    }
    this.log(t, kind, at, { episodeId: episode?.episodeId ?? null, from, to: "running" });
  }

  /** Closes the episode's metric row when it is still open (a flag closed it at flag time). */
  private closeMetric(t: Tracked, at: number, origin: SilenceOrigin): void {
    if (t.metricId === null) return;
    this.options.silence?.close(
      t.metricId,
      at,
      origin,
      t.episode?.askedAt != null || t.askInFlight ? "asked" : "not_asked",
    );
    t.metricId = null;
  }

  /** `longRunning`: one tool call open `watchdogLongRunningMs` (wall); never moves the state. */
  private longRunning(t: Tracked, wall: number): void {
    let oldest: [string, OpenTool] | null = null;
    for (const entry of t.openTools) {
      if (oldest === null || entry[1].since < oldest[1].since) oldest = entry;
    }
    for (const id of t.longLogged) if (!t.openTools.has(id)) t.longLogged.delete(id);
    if (oldest === null || wall - oldest[1].since < this.config.longRunningMs) {
      t.row.longRunningAt = null;
      return;
    }
    t.row.longRunningAt = oldest[1].since + this.config.longRunningMs;
    if (t.longLogged.has(oldest[0])) return;
    t.longLogged.add(oldest[0]);
    this.log(t, "long_running", wall, { detail: { tool: oldest[1].name } });
  }

  // ---- status ask (AD-66) -------------------------------------------------------------------

  /** Re-publishes the `ask` of the session's silent or flagged subagents after a parent change. */
  private markAskDirty(sessionId: string, dirty: Set<Tracked>): void {
    for (const t of this.of(sessionId)) {
      const state = t.row.state;
      if (state === "silent" || state === "status_asked" || state === "flagged_stuck") dirty.add(t);
    }
  }

  /** The AD-66 decision for one subagent from what the roster and the domain know now. */
  private decide(t: Tracked, origin: "manual" | "auto"): AskDecision {
    const { roster, asks } = this.options;
    const sessionId = t.row.sessionId;
    const record = roster.entry(sessionId)?.record;
    const ep = t.episode;
    const parent = this.options.parent?.(sessionId) ?? NO_PARENT;
    return askDecision({
      origin,
      shape: t.row.shape,
      state: t.row.state,
      episodeAsked: ep !== null && ep.outcome === null && ep.askedAt !== null,
      inFlight: t.askInFlight,
      live: record?.live ?? false,
      sessionState: record?.state ?? "ended",
      turnEnded: parent.turnEnded,
      steer: this.steerOf(sessionId, record),
      openAgentCall: parent.openAgentCall,
      fgSibling: this.of(sessionId).some(
        (other) =>
          other !== t && other.row.state !== "finished" && other.row.shape !== "background",
      ),
      autoAsk: this.config.autoAsk,
      afterReconcile: t.afterReconcile,
      capLeft:
        origin === "auto"
          ? this.config.askDailyCap - (asks?.autoSince(this.clock.wall()) ?? 0) - this.capReserved
          : 0,
    });
  }

  private steerOf(sessionId: string, record: SessionRecord | undefined): AskSteer {
    const base: AskSteer = record
      ? this.options.roster.steer(record)
      : { message: false, reason: "not_live" };
    return this.options.steer ? this.options.steer(sessionId, base) : base;
  }

  /** `SubagentSummary.ask`: whether `subagents.askStatus` would be accepted now. */
  private askOf(t: Tracked): { possible: boolean; reason: AskReason | null } {
    const decision = this.decide(t, "manual");
    return decision.ok
      ? { possible: true, reason: null }
      : { possible: false, reason: decision.reason };
  }

  /**
   * `subagents.askStatus`: the manual ask. Refused with the AD-66 reason, else sent at once; not
   * capped per day. The outcome is the router's (`delivery`, `messageId`, or its refusal).
   */
  async askStatus(sessionId: string, agentId: string): Promise<AskOutcome> {
    const t = this.get(sessionId, agentId);
    if (!t) return refuse(404, ErrorCodes.subagentNotFound, "Unknown subagent.");
    const decision = this.decide(t, "manual");
    if (!decision.ok) {
      if (decision.reason === "session_not_live") {
        return refuse(409, ErrorCodes.sessionNotLive, "The session is not running.");
      }
      return refuse(422, ErrorCodes.askNotPossible, "A status ask cannot go now.", {
        reason: decision.reason,
        ...(decision.steerReason === undefined ? {} : { steerReason: decision.steerReason }),
      });
    }
    const sending = this.dispatchAsk(t, "manual");
    this.commitOne(t); // `ask` turns `already_asked` while it is in flight
    const result = await sending;
    this.commitOne(t);
    return result;
  }

  /**
   * `subagents.markFalseAlarm` (AD-67): marks a flagged episode of this subagent a false alarm,
   * or undoes the mark. The store's `false_alarm*` rows are the truth (the last one wins); the
   * in-memory episode mirrors them for the subagent's last episode. A user command: written and
   * committed at once. Idempotent per episode and value: no row and no metric for the same value.
   */
  markFalseAlarm(
    sessionId: string,
    agentId: string,
    episodeId: string,
    value: boolean,
  ): MarkOutcome {
    const t = this.get(sessionId, agentId);
    if (!t) return { ok: false, status: 404, code: ErrorCodes.subagentNotFound };
    const last = t.episode?.episodeId === episodeId ? t.episode : null;
    let flagged: boolean;
    let current: boolean;
    if (last) {
      flagged = last.flaggedAt !== null;
      current = last.falseAlarm;
    } else {
      let stored: ReturnType<typeof episodeFlagState> = null;
      try {
        stored = episodeFlagState(this.options.db, sessionId, agentId, episodeId);
      } catch (error) {
        this.options.log.error("watchdog_read_failed", { code: errorCode(error) });
        return { ok: false, status: 500, code: ErrorCodes.internal };
      }
      flagged = stored?.flagged ?? false;
      current = stored?.falseAlarm ?? false;
    }
    if (!flagged) return { ok: false, status: 409, code: ErrorCodes.episodeNotFlagged };
    if (current === value) return { ok: true, episodeId, falseAlarm: value };
    const wall = this.clock.wall();
    if (last) last.falseAlarm = value;
    this.log(t, value ? "false_alarm" : "false_alarm_undone", wall, {
      episodeId,
      detail: { falseAlarm: value },
    });
    this.options.falseAlarms?.record({
      sessionId,
      projectId: t.row.projectId,
      at: wall,
      episodeId,
      marked: value,
    });
    this.commitOne(t);
    return { ok: true, episodeId, falseAlarm: value };
  }

  /** The automatic ask (AD-66), checked on every evaluation from `askMs` until the flag. */
  private autoAsk(t: Tracked, mono: number, wall: number, atFlag: boolean): void {
    const ep = t.episode;
    if (!ep || ep.outcome !== null || ep.askedAt !== null || ep.askSkipped !== null) return;
    if (t.row.state !== "silent" || t.askInFlight) return;
    if (mono - t.lastSignMono < this.config.askMs) return;
    const decision = this.decide(t, "auto");
    if (decision.ok) {
      const episodeId = ep.episodeId;
      void this.dispatchAsk(t, "auto")
        .then((result) => {
          if (!result.ok) this.skipAsk(t, episodeId, skipReasonOf(result), this.clock.wall());
        })
        .catch((error) => {
          // `dispatchAsk` released the in-flight flag and the cap slot already (as a failed send).
          this.options.log.error("subagent_ask_failed", { name: errorName(error) });
        })
        .finally(() => this.commitOne(t));
      // `ask` turns `already_asked` while the send is in flight.
      this.commitOne(t);
      return;
    }
    // A working parent only waits; at the flag it is the last word.
    if (decision.defer && !atFlag) return;
    this.skipAsk(t, ep.episodeId, decision.reason, wall);
  }

  /** One `ask_skipped` row per episode (the automatic ask), the reason on the episode. */
  private skipAsk(t: Tracked, episodeId: string, reason: AskReason, wall: number): void {
    const ep = t.episode;
    if (!ep || ep.episodeId !== episodeId || ep.outcome !== null || ep.askSkipped !== null) return;
    ep.askSkipped = reason;
    this.log(t, "ask_skipped", wall, {
      episodeId,
      reason,
      detail: { origin: "auto" },
    });
  }

  /**
   * Sends the fixed text (both origins). The in-flight flag and, for the automatic ask, a daily
   * cap slot are taken before the await, so a manual and an automatic ask never both go. The
   * reply is never read.
   */
  private async dispatchAsk(t: Tracked, origin: "manual" | "auto"): Promise<AskOutcome> {
    const episodeId = t.episode?.episodeId ?? null;
    t.askInFlight = true;
    if (origin === "auto") this.capReserved += 1;
    try {
      let result: AskOutcome;
      const message = this.options.message;
      if (!message) {
        result = refuse(502, ErrorCodes.channelFailed, "The session host did not answer.");
      } else {
        const text = askText({
          agentType: t.row.agentType,
          startedAt: t.row.startedAt,
          silentMs: Math.max(0, this.clock.mono() - t.lastSignMono),
        });
        try {
          result = await message({ sessionId: t.row.sessionId, text, origin: "watchdog" });
        } catch (error) {
          this.options.log.error("subagent_ask_send_failed", { name: errorName(error) });
          result = refuse(502, ErrorCodes.channelFailed, "The session host did not answer.");
        }
      }
      if (result.ok) this.applyAsk(t, origin, result.delivery, episodeId, this.clock.wall());
      return result;
    } finally {
      t.askInFlight = false;
      if (origin === "auto") this.capReserved -= 1;
    }
  }

  /**
   * An ask went: the metric and the `ask_sent` row always; the episode, `asked_at` and the
   * `status_asked` state only while the episode it was sent in is still open. Never a sign of life.
   */
  private applyAsk(
    t: Tracked,
    origin: "manual" | "auto",
    delivery: "host" | "plugin",
    episodeId: string | null,
    wall: number,
  ): void {
    this.options.asks?.record({
      sessionId: t.row.sessionId,
      projectId: t.row.projectId,
      at: wall,
      origin,
      channel: delivery,
    });
    const detail = { origin, channel: delivery === "plugin" ? "route" : "host" };
    const ep = t.episode;
    if (ep && ep.episodeId === episodeId && ep.outcome === null && t.row.state !== "finished") {
      const from = t.row.state;
      ep.askedAt = wall;
      t.row.askedAt = wall;
      if (from === "silent") t.row.state = "status_asked";
      this.log(t, "ask_sent", wall, { episodeId, from, to: t.row.state, detail });
      return;
    }
    this.log(t, "ask_sent", wall, { episodeId, detail });
  }

  /** Writes and publishes one subagent after an ask finished (outside any observation). */
  private commitOne(t: Tracked): void {
    try {
      this.commit(new Set([t]), new Set([t.row.sessionId]), this.clock.wall());
    } catch (error) {
      this.options.log.error("subagent_ask_failed", { name: errorName(error) });
    }
  }

  // ---- log ---------------------------------------------------------------------------------

  private newId(prefix: "epi" | "wdg"): string {
    return this.options.newId?.(prefix) ?? `${prefix}_${ulid()}`;
  }

  /** Queues one `watchdog_events` row; it is written with the next commit (AD-67). */
  log(
    t: Tracked,
    kind: WatchdogEventKind,
    at: number,
    fields: {
      episodeId?: string | null;
      from?: SubagentState | null;
      to?: SubagentState | null;
      reason?: string | null;
      detail?: WatchdogEventRow["detail"];
    } = {},
  ): void {
    this.logQueue.push({
      id: this.newId("wdg"),
      sessionId: t.row.sessionId,
      agentId: t.row.agentId,
      episodeId: fields.episodeId ?? null,
      at,
      kind,
      fromState: fields.from ?? null,
      toState: fields.to ?? null,
      reason: fields.reason ?? null,
      detail: fields.detail ?? null,
    });
    // A store that keeps failing must not grow the queue without bound.
    if (this.logQueue.length > LOG_QUEUE_MAX) this.logQueue.shift();
  }

  // ---- state changes -----------------------------------------------------------------------

  private finishAt(t: Tracked, reason: SubagentEndReason, now: number, force = false): void {
    const was = t.row.state;
    if (was === "finished" && !force) return;
    const episode = t.episode;
    const open = was !== "finished" && episode !== null && episode.outcome === null;
    if (open) {
      episode.endedAt = now;
      episode.outcome = "finished";
      this.closeMetric(t, now, "finished");
    }
    t.row.state = "finished";
    t.row.endedAt = now;
    t.row.endReason = reason;
    t.row.lastSignAt = Math.max(t.row.lastSignAt, now);
    t.row.silentSince = null;
    t.row.longRunningAt = null;
    t.permissionOpen = false;
    t.seenWait = false;
    t.paused = false;
    t.cpuActive = false;
    t.openTools.clear();
    this.options.onFinished?.(t, now);
    this.syncOpenTool(t);
    if (was !== "finished") {
      this.log(t, "finished", now, {
        episodeId: open ? episode.episodeId : null,
        from: was,
        to: "finished",
        reason,
      });
    }
    // The same activity a restart rebuilds for a finished row.
    t.activity = { ...activityKindOf("working", null), since: now };
    this.options.log.info("subagent_finished", {
      sessionId: t.row.sessionId,
      agentId: t.row.agentId,
      reason,
    });
  }

  /** Mirrors the most recently started open tool into the row's `open_tool_*` columns. */
  syncOpenTool(t: Tracked): void {
    let latest: [string, OpenTool] | null = null;
    for (const entry of t.openTools) {
      if (latest === null || entry[1].since >= latest[1].since) latest = entry;
    }
    t.row.openToolUseId = latest?.[0] ?? null;
    t.row.openToolName = latest?.[1].name ?? null;
    t.row.openToolStartedAt = latest?.[1].since ?? null;
  }

  private activityAt(
    t: Tracked,
    state: "working" | "waiting",
    tool: string | null,
    now: number,
  ): void {
    const { kind, tool: shown } = activityKindOf(state, tool);
    if (t.activity.kind !== kind || t.activity.tool !== shown) {
      t.activity = { kind, tool: shown, since: now };
    }
  }

  // ---- storage and events ------------------------------------------------------------------

  /** Rows whose last store write failed: written again with the next commit. */
  private readonly unwritten = new Set<Tracked>();

  /** One transaction over the changed rows, then the events (after the commit). */
  private commit(dirty: Set<Tracked>, sessions: Set<string>, now: number): void {
    const { db, bus, log, roster } = this.options;
    for (const t of this.unwritten) dirty.add(t);
    this.unwritten.clear();
    // A subagent pruned meanwhile (an ask was in flight) is gone from memory: never written again.
    for (const t of dirty) {
      if (this.tracked.get(keyOf(t.row.sessionId, t.row.agentId)) !== t) dirty.delete(t);
    }
    if (dirty.size === 0 && sessions.size === 0 && this.logQueue.length === 0) return;
    const changed = [...dirty].filter(
      (t) =>
        this.published.get(keyOf(t.row.sessionId, t.row.agentId)) !==
        JSON.stringify(this.summary(t)),
    );
    let written = true;
    let logged: WatchdogEventRow[] = [];
    if (changed.length > 0 || this.logQueue.length > 0) {
      const batch = this.logQueue.slice();
      try {
        inTransaction(db, () => {
          for (const t of changed) upsertSubagent(db, t.row);
          for (const row of batch) insertWatchdogEvent(db, row);
        });
        this.logQueue.splice(0, batch.length);
        logged = batch;
      } catch (error) {
        // Memory (and so the snapshot) already holds the change: clients still get the events.
        written = false;
        for (const t of changed) this.unwritten.add(t);
        log.error("watchdog_write_failed", { code: errorCode(error) });
      }
    }
    // One `watchdog.logged` per row, only once it is in the store (AD-67).
    for (const row of logged) bus.publish(EventTypes.watchdogLogged, { entry: toLogEntry(row) });
    for (const t of changed) {
      const summary = this.summary(t);
      // After a failed write the summary stays unrecorded, so the next observation writes it.
      if (written)
        this.published.set(keyOf(t.row.sessionId, t.row.agentId), JSON.stringify(summary));
      if (roster.isInRoster(t.row.sessionId, now)) {
        bus.publish(EventTypes.subagentUpdated, { subagent: summary });
      }
    }
    for (const sessionId of new Set([...sessions, ...changed.map((t) => t.row.sessionId)])) {
      const counts = JSON.stringify(this.counts(sessionId));
      if ((this.publishedCounts.get(sessionId) ?? JSON.stringify(countsOf([]))) === counts)
        continue;
      this.publishedCounts.set(sessionId, counts);
      const session = roster.wireIfInRoster(sessionId, now);
      if (session) bus.publish(EventTypes.sessionUpdated, { session });
    }
  }

  private summary(t: Tracked): SubagentSummary {
    const { row, activity } = t;
    const inTool =
      row.openToolName !== null && row.openToolStartedAt !== null
        ? { name: row.openToolName, since: toTime(row.openToolStartedAt), cpuActive: t.cpuActive }
        : null;
    const ep = t.episode;
    const episode: SubagentEpisode | null = ep
      ? {
          episodeId: ep.episodeId,
          silentSince: toTime(ep.silentSince),
          askedAt: ep.askedAt === null ? null : toTime(ep.askedAt),
          askSkipped: ep.askSkipped,
          flaggedAt: ep.flaggedAt === null ? null : toTime(ep.flaggedAt),
          flagReason: ep.flagReason,
          falseAlarm: ep.falseAlarm,
          endedAt: ep.endedAt === null ? null : toTime(ep.endedAt),
          outcome: ep.outcome,
        }
      : null;
    return {
      sessionId: row.sessionId,
      agentId: row.agentId,
      projectId: row.projectId,
      agentType: row.agentType,
      shape: row.shape,
      parentToolUseId: row.parentToolUseId,
      state: row.state,
      activity: { kind: activity.kind, since: toTime(activity.since), tool: activity.tool },
      inTool,
      longRunning: row.longRunningAt !== null,
      startedAt: toTime(row.startedAt),
      endedAt: row.endedAt === null ? null : toTime(row.endedAt),
      endReason: row.endReason,
      lastSignAt: toTime(row.lastSignAt),
      silentSince: row.silentSince === null ? null : toTime(row.silentSince),
      episode,
      ask: this.askOf(t),
    };
  }

  // ---- indexes -----------------------------------------------------------------------------

  get(sessionId: string, agentId: string): Tracked | undefined {
    return this.tracked.get(keyOf(sessionId, agentId));
  }

  /**
   * Drops memory the store and the roster no longer hold; never writes the store or publishes.
   * A session the roster forgot loses every key; a finished subagent of a not-live session
   * goes once it is past the store's retention cutoff (`RETENTION.subagentsMs`).
   */
  private prune(now: number): void {
    const cutoff = now - RETENTION.subagentsMs;
    const sessionIds = new Set<string>([
      ...this.sessionsOf.keys(),
      ...this.publishedCounts.keys(),
      ...(this.options.extraSessionIds?.() ?? []),
    ]);
    let subagents = 0;
    let sessions = 0;
    for (const sessionId of sessionIds) {
      const entry = this.options.roster.entry(sessionId);
      const group = this.sessionsOf.get(sessionId);
      if (!entry) {
        for (const t of group?.values() ?? []) {
          this.forget(t);
          subagents += 1;
        }
        this.dropSession(sessionId);
        sessions += 1;
        continue;
      }
      if (entry.record.live || !group) continue;
      for (const t of [...group.values()]) {
        if (t.row.state !== "finished" || t.row.lastSignAt >= cutoff) continue;
        this.forget(t);
        subagents += 1;
      }
      if (group.size === 0) {
        this.dropSession(sessionId);
        sessions += 1;
      }
    }
    if (subagents > 0 || sessions > 0) {
      this.options.log.info("watchdog_pruned", { subagents, sessions });
    }
  }

  private forget(t: Tracked): void {
    const key = keyOf(t.row.sessionId, t.row.agentId);
    this.tracked.delete(key);
    this.published.delete(key);
    this.unwritten.delete(t);
    this.sessionsOf.get(t.row.sessionId)?.delete(t.row.agentId);
  }

  private dropSession(sessionId: string): void {
    this.sessionsOf.delete(sessionId);
    this.publishedCounts.delete(sessionId);
    this.options.onSessionDropped?.(sessionId);
  }

  of(sessionId: string): Tracked[] {
    return [...(this.sessionsOf.get(sessionId)?.values() ?? [])];
  }

  running(): Tracked[] {
    return [...this.tracked.values()].filter((t) => t.row.state !== "finished");
  }

  /** The memory the watchdog holds per key, for the tests that assert the prune frees it all. */
  heldMaps(): Record<
    "tracked" | "bySession" | "published" | "publishedCounts",
    ReadonlyMap<string, unknown>
  > {
    return {
      tracked: this.tracked,
      bySession: this.sessionsOf,
      published: this.published,
      publishedCounts: this.publishedCounts,
    };
  }

  bySession(): Map<string, Tracked[]> {
    const out = new Map<string, Tracked[]>();
    for (const [sessionId, subagents] of this.sessionsOf)
      out.set(sessionId, [...subagents.values()]);
    return out;
  }

  private add(t: Tracked): void {
    this.tracked.set(keyOf(t.row.sessionId, t.row.agentId), t);
    let subagents = this.sessionsOf.get(t.row.sessionId);
    if (!subagents) {
      subagents = new Map();
      this.sessionsOf.set(t.row.sessionId, subagents);
    }
    subagents.set(t.row.agentId, t);
  }
}

/** The last episode from the log, else from the row's own columns while one is open. */
function episodeOf(row: SubagentRow, stored: StoredEpisode | undefined): Episode | null {
  if (stored) return { ...stored };
  if (row.episodeId === null) return null;
  const open =
    row.state === "silent" || row.state === "status_asked" || row.state === "flagged_stuck";
  return {
    episodeId: row.episodeId,
    silentSince: row.silentSince ?? row.lastSignAt,
    askedAt: row.askedAt,
    askSkipped: null,
    flaggedAt: row.flaggedAt,
    flagReason: row.flagReason,
    endedAt: null,
    outcome: open ? null : "recovered",
    falseAlarm: false,
  };
}

function refuse(
  status: number,
  code: string,
  message: string,
  details?: Record<string, unknown>,
): AskOutcome {
  return details
    ? { ok: false, status, code, message, details }
    : { ok: false, status, code, message };
}

/** The `ask_skipped` reason of a refused automatic send. */
function skipReasonOf(result: { code: string }): AskReason {
  if (result.code === ErrorCodes.channelBusy) return "parent_busy";
  if (result.code === ErrorCodes.sessionNotLive) return "session_not_live";
  return "no_message_channel";
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "unknown";
}

function errorCode(error: unknown): string {
  return String((error as { code?: unknown } | null)?.code ?? "unknown");
}
