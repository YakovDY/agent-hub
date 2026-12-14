/**
 * The watchdog domain (E04 AD-61, AD-62, AD-69), story 4.1: the subagent model.
 *
 * It owns every tracked subagent. A subagent exists only after `SubagentStart` (helper agents
 * that never started are ignored), keyed `(sessionId, agentId)`. The roster reducer keeps
 * ignoring subagent tool hooks for the main session (row H8); the sink hands every signal to
 * `observe` after the roster applied and published it. Each observation is one synchronous
 * transaction over the changed rows, then `subagent.updated` per changed summary and, when a
 * session's counts changed, `session.updated` (the attention domain's precedent).
 *
 * Linking (AD-61): the main agent's `PreToolUse Agent|Task` is remembered per session; the next
 * `SubagentStart` within 2 s takes the oldest one as a provisional `parentToolUseId` and `shape`;
 * `meta.json` (read at once, else on the next tick) confirms or corrects both. Ending (AD-62):
 * `SubagentStop`; the parent's `PostToolUse` of a confirmed foreground link; the session no
 * longer live; a parent `Stop` that omits a background subagent, or `meta.json` `finished` at a
 * reconcile. A later hook reopens a subagent ended by anything but `SubagentStop`.
 *
 * Silence (story 4.2, AD-63 to AD-65, AD-67, AD-68): three signs of life (a hook of its own,
 * growth of its trace file by `stat`, CPU of processes attributed by start time to its own open
 * tool), a monotonic silence clock per subagent that pauses while it waits for the user and
 * restarts at core start and wake, the states `running -> silent -> flagged_stuck -> running`,
 * `longRunning` (a field, never a state), the `watchdog_events` log and one `subagent.silence`
 * metric row per episode. The false-alarm mark comes in story 4.4.
 *
 * Status ask (story 4.3, AD-66): the first message the hub sends without a user command. The
 * pure `askDecision` rule gives the live `SubagentSummary.ask` (manual rules) and decides the
 * automatic ask (`watchdogAutoAsk`, default off) and the manual `askStatus`. Both send the fixed
 * text through the late-bound `send` (the router-backed sender, origin `watchdog`), once per
 * episode; a sent ask moves `silent` to `status_asked`, is logged `ask_sent` and metered
 * `subagent.ask`, and is never a sign of life. The reply is never read. A reconcile never asks.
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
  type SubagentState,
  type SubagentSummary,
  toTime,
} from "@agent-hub/contract";
import { ulid } from "ulid";
import { activityKindOf } from "../../../domain/activity.ts";
import { type Clock, systemClock, systemTimers, type Timers } from "../../../domain/clock.ts";
import type { AskMetricsApi } from "../../../domain/metrics/asks.ts";
import type { FalseAlarmMetricsApi } from "../../../domain/metrics/false-alarms.ts";
import type { SilenceEpisodesApi, SilenceOrigin } from "../../../domain/metrics/silence.ts";
import type { Roster } from "../../../domain/roster.ts";
import type { EventBus } from "../../../events/bus.ts";
import type { Logger } from "../../../log.ts";
import { inTransaction } from "../../../store/commands.ts";
import type { Db } from "../../../store/db.ts";
import { RETENTION } from "../../../store/retention.ts";
import { loadSubagents, type SubagentRow, upsertSubagent } from "../../../store/subagents.ts";
import {
  episodeFlagState,
  insertWatchdogEvent,
  loadEpisodes,
  type StoredEpisode,
  type WatchdogEventKind,
  type WatchdogEventRow,
} from "../../../store/watchdog-events.ts";
import { AGENT_TOOL_NAMES } from "../hook-ingress/meta.ts";
import type { PsRow } from "../process-probe.ts";
import type { Change } from "../sessions.ts";
import type { HookSignal, Signal } from "../signals.ts";
import type { SubagentFiles, SubagentMeta } from "../transcript/subagent-files.ts";
import { CpuAttributor, type ToolRecord } from "./cpu.ts";
import { toLogEntry } from "./log-entry.ts";
import {
  type AskDecision,
  askDecision,
  askText,
  claimPending,
  confirmLink,
  countsOf,
  DEFAULT_WATCHDOG_CONFIG,
  endsOnParentReturn,
  flagReasonOf,
  LINK_WINDOW_MS,
  omittedByStop,
  type PendingCall,
  reopensOnHook,
  returnReason,
  shapeOfCall,
  silenceTarget,
  type WatchdogConfig,
} from "./model.ts";

export { DEFAULT_WATCHDOG_CONFIG, type WatchdogConfig } from "./model.ts";

/** The watchdog tick: meta reads, trace `stat`s and the silence evaluation run this often. */
export const WATCHDOG_TICK_MS = 10_000;

/** Pending `Agent` calls kept per session (a runaway session cannot grow it). */
const PENDING_MAX = 32;

/** Hooks of the main agent that mean it is working (they end its "turn ended" mark). */
const MAIN_ACTIVITY: ReadonlySet<string> = new Set([
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "PermissionRequest",
  "PermissionDenied",
]);

/** `agent_type` values are cut to the contract's bound. */
const AGENT_TYPE_MAX = 128;

/** Tool records kept per session for CPU attribution (open ones are never dropped). */
const TOOL_RECORDS_MAX = 256;

/** Closed own tool ids kept per subagent. */
const CLOSED_TOOLS_MAX = 256;

/** Most distinct `meta.json` key sets kept for doctor's census. */
const META_KEY_SETS_MAX = 20;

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

/** One tracked subagent: the stored row plus what lives in memory only. */
interface Tracked {
  row: SubagentRow;
  /** `meta.json` confirmed the link and shape (memory only: re-read on restart). */
  confirmed: boolean;
  /** Open tool calls of the subagent itself, by `tool_use_id` (insertion order = start order). */
  openTools: Map<string, OpenTool>;
  activity: Activity;
  /** The unreadable `meta.json` was logged once. */
  metaWarned: boolean;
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
  /** Trace size at the last tick; null before the first stat. */
  traceSize: number | null;
  /** Tool calls already logged `long_running`. */
  longLogged: Set<string>;
  /** Own tool calls whose end hook arrived (a late `PreToolUse` of one is ignored). */
  closedTools: Set<string>;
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
  | { ok: false; status: number; code: string };

export interface WatchdogOptions {
  db: Db;
  bus: EventBus;
  log: Logger;
  roster: Roster;
  files: SubagentFiles;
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
   * Sends the fixed ask text to a session through the router with origin `watchdog` (late-bound
   * in `main.ts`); every ask is refused `channel_failed` when absent.
   */
  send?: (sessionId: string, text: string) => Promise<AskOutcome>;
  /** The PID of a session's CLI (`roster.cliPid`); no CPU signs when absent or null. */
  cliPid?: (sessionId: string) => number | null;
  /** `subagentKey`s of subagents with an open E03 request of their own (AD-64 pause). */
  openAgentWaits?: () => ReadonlySet<string>;
  /** Id source for `epi_` and `wdg_` ids (tests). */
  newId?: (prefix: "epi" | "wdg") => string;
}

const NO_WAITS: ReadonlySet<string> = new Set();

/** Queued log rows kept while the store fails. */
const LOG_QUEUE_MAX = 1000;

/** How often `tick()` prunes memory the store and the roster no longer hold (monotonic ms). */
const PRUNE_EVERY_MS = 5 * 60_000;

const keyOf = (sessionId: string, agentId: string): string => `${sessionId}\u0000${agentId}`;

/** The key `openAgentWaits` returns for a subagent. */
export const subagentKey = keyOf;

export class WatchdogDomain {
  private readonly options: WatchdogOptions;
  private readonly clock: Clock;
  private readonly timers: Timers;
  private readonly tracked = new Map<string, Tracked>();
  private readonly bySession = new Map<string, Map<string, Tracked>>();
  private readonly pending = new Map<string, PendingCall[]>();
  /** The last published summary per subagent (JSON), so an unchanged one is not evented again. */
  private readonly published = new Map<string, string>();
  /** The last published counts per session (JSON). */
  private readonly publishedCounts = new Map<string, string>();
  private readonly keySets = new Map<string, string[]>();
  private readonly config: WatchdogConfig;
  private readonly tools = new Map<string, ToolRecord[]>();
  private readonly cpu = new CpuAttributor();
  /** Log rows written with the next commit (kept when a write fails). */
  private readonly logQueue: WatchdogEventRow[] = [];
  /** Per session: its roster record was `waiting` with `permission_prompt` at the last signal. */
  private readonly waitingPermission = new Map<string, boolean>();
  /** Per session: the main agent's open `Agent` call ids (it is blocked inside a subagent call). */
  private readonly openAgentCalls = new Map<string, Set<string>>();
  /** Per session: the main agent's last turn ended (`Stop`) and no main hook came since. */
  private readonly turnEnded = new Map<string, boolean>();
  /** Automatic asks being sent now (their daily cap slots are reserved). */
  private capReserved = 0;
  private timer: unknown = null;
  private stopped = true;
  /** Monotonic time of the last prune; null until the first tick. */
  private lastPruneMono: number | null = null;

  constructor(options: WatchdogOptions) {
    this.options = options;
    this.clock = options.clock ?? systemClock;
    this.timers = options.timers ?? systemTimers;
    this.config = options.config ?? DEFAULT_WATCHDOG_CONFIG;
    // The E03 request's own events end the pause at once, also when it opens and resolves
    // between two ticks (AD-64).
    options.bus.subscribe((event) => this.onBusEvent(event));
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
      const wall = this.clock.wall();
      const mono = this.clock.mono();
      if (event.type === EventTypes.attentionOpened) t.seenWait = true;
      else this.endWait(t, wall);
      const dirty = new Set([t]);
      this.evaluate(dirty, mono, wall);
      this.commit(dirty, new Set([sessionId]), wall);
    } catch (error) {
      this.options.log.error("subagent_wait_failed", { name: errorName(error) });
    }
  }

  /**
   * Ends the permission pause of one subagent (the user's answer, or the session's roster record
   * leaving `waiting`): the approved tool's process can start only now, so its open tool calls
   * are ready at `at` for the CPU attribution.
   */
  private endWait(t: Tracked, at: number): void {
    t.permissionOpen = false;
    t.seenWait = false;
    for (const record of this.tools.get(t.row.sessionId) ?? []) {
      if (record.agentId === t.row.agentId && record.endWall === null) record.readyWall = at;
    }
  }

  /** Loads the stored subagents (core start, before any hook). Throws on a store error. */
  boot(): void {
    const episodes = loadEpisodes(this.options.db);
    const mono = this.clock.mono();
    const claimed = new Set<number>();
    for (const row of loadSubagents(this.options.db)) {
      const tool = row.openToolName;
      const since = row.openToolStartedAt;
      const openTools = new Map<string, OpenTool>();
      if (row.state !== "finished" && tool !== null && since !== null) {
        openTools.set(row.openToolUseId ?? "", { name: tool, since });
        // The open tool keeps crediting its CPU after a restart (AD-63, req 7).
        this.recordOf(row.sessionId).push({
          toolUseId: row.openToolUseId ?? `boot:${row.agentId}`,
          agentId: row.agentId,
          name: tool,
          startWall: since,
          endWall: null,
        });
      }
      const episode = episodeOf(row, episodes.get(keyOf(row.sessionId, row.agentId)));
      const open = row.state === "finished" || tool === null ? null : tool;
      const kind = activityKindOf("working", open);
      this.add({
        row,
        confirmed: false,
        openTools,
        activity: {
          kind: kind.kind,
          since:
            since ?? (row.state === "finished" ? (row.endedAt ?? row.lastSignAt) : row.lastSignAt),
          tool: kind.tool,
        },
        metaWarned: false,
        lastSignMono: mono,
        episode,
        metricId: this.claimMetric(row, claimed),
        // A restart while the session waits on a permission prompt keeps the subagent paused.
        permissionOpen: row.state !== "finished" && this.waitingOnPermission(row.sessionId),
        seenWait: false,
        paused: false,
        cpuActive: false,
        traceSize: null,
        longLogged: new Set(
          row.longRunningAt !== null && row.openToolUseId !== null ? [row.openToolUseId] : [],
        ),
        closedTools: new Set(),
        askInFlight: false,
        afterReconcile: false,
      });
      const t = this.get(row.sessionId, row.agentId);
      if (t) this.published.set(keyOf(row.sessionId, row.agentId), JSON.stringify(this.summary(t)));
    }
    for (const sessionId of this.bySession.keys()) {
      this.publishedCounts.set(sessionId, JSON.stringify(this.counts(sessionId)));
      this.waitingPermission.set(sessionId, this.waitingOnPermission(sessionId));
    }
    // A metric row no stored silent subagent claims would stay open forever (AD-68).
    this.options.silence?.closeOrphans(claimed, this.clock.wall());
    // FB-59: counts only, so a missing sidebar line can be told from a missing load.
    this.options.log.info("subagents_loaded", {
      subagents: this.tracked.size,
      sessions: this.bySession.size,
    });
  }

  /** The session's roster record is `waiting` on a permission prompt now. */
  private waitingOnPermission(sessionId: string): boolean {
    const record = this.options.roster.entry(sessionId)?.record;
    return record?.state === "waiting" && record.waitingFor === "permission_prompt";
  }

  /** Starts the meta tick. */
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
    const subagents = this.bySession.get(sessionId);
    return countsOf([...(subagents?.values() ?? [])].map((t) => t.row.state));
  }

  /** Every tracked subagent of the sessions in the roster window at `now`. */
  summaries(now: number): SubagentSummary[] {
    const out: Tracked[] = [];
    for (const [sessionId, subagents] of this.bySession) {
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

  /** The distinct `meta.json` key sets seen since the core started (names only, for doctor). */
  metaKeys(): string[][] {
    return [...this.keySets.values()].map((keys) => [...keys]);
  }

  /**
   * Observes one signal after the roster applied and published it: hooks of tracked subagents,
   * the parent's Agent calls, and sessions that left `live`.
   */
  observe(signal: Signal, changes: readonly Change[]): void {
    const dirty = new Set<Tracked>();
    const sessions = new Set<string>();
    const now = signal.kind === "hook" ? signal.at.wall : this.clock.wall();
    const mono = signal.kind === "hook" ? signal.at.mono : this.clock.mono();
    if (signal.kind === "hook" && changes.some((change) => change.kind === "hookSeen")) {
      this.onHook(signal, dirty, sessions);
    }
    for (const change of changes) {
      if (change.kind !== "session") continue;
      const { record } = change;
      // FB-59: back in the roster; a client dropped its subagents when it left.
      if (change.event === "added") this.republish(record.sessionId);
      if (!record.live) {
        this.endSession(record.sessionId, now, dirty, sessions);
        this.waitingPermission.delete(record.sessionId);
        continue;
      }
      // The parent's state, holder or steer may have changed: `ask` is re-published.
      this.markAskDirty(record.sessionId, dirty);
      // Approving in a terminal or an IDE sends no hook: the roster record leaving
      // `waiting`/`permission_prompt` ends every subagent pause of that session (AD-64).
      const waiting = record.state === "waiting" && record.waitingFor === "permission_prompt";
      const was = this.waitingPermission.get(record.sessionId) ?? false;
      this.waitingPermission.set(record.sessionId, waiting);
      // A hook of the subagent itself decides in `agentHook` (its own PostToolUse may leave
      // another own tool's prompt open); the roster leaving the wait through a poll or a probe
      // is the only sign a terminal or an IDE gives.
      if (was && !waiting && signal.kind !== "hook") {
        for (const t of this.of(record.sessionId)) {
          if (t.row.state === "finished" || !t.permissionOpen) continue;
          this.endWait(t, now);
          dirty.add(t);
          sessions.add(record.sessionId);
        }
      }
    }
    this.evaluate(dirty, mono, now);
    this.commit(dirty, sessions, now);
  }

  /**
   * Every tick: reads `meta.json` of unconfirmed subagents (never ends one from it), stats the
   * trace file of each running subagent once (growth is a sign of life, AD-63) and evaluates the
   * silence clock of all of them.
   */
  tick(): void {
    const dirty = new Set<Tracked>();
    const sessions = new Set<string>();
    const wall = this.clock.wall();
    const mono = this.clock.mono();
    if (this.lastPruneMono === null || mono - this.lastPruneMono >= PRUNE_EVERY_MS) {
      this.lastPruneMono = mono;
      this.prune(wall);
    }
    for (const t of this.tracked.values()) {
      if (t.row.state === "finished") continue;
      if (!t.confirmed) this.readMeta(t, wall, false);
      if (this.config.enabled) this.traceSign(t, wall, mono);
      dirty.add(t);
      sessions.add(t.row.sessionId);
    }
    this.evaluate(dirty, mono, wall);
    this.commit(dirty, sessions, wall);
  }

  /**
   * One `ps` sample from the process probe (the one existing call, `etime` included): processes
   * attributed by start time to a subagent's own open tool that grew by at least
   * `watchdogCpuLifeMs` are a sign of life for it (AD-63). Then every silence clock is evaluated.
   */
  cpuSample(rows: readonly PsRow[], sampledAt: number): void {
    const wall = this.clock.wall();
    const mono = this.clock.mono();
    const dirty = new Set<Tracked>();
    const sessions = new Set<string>();
    if (this.config.enabled && this.tracked.size > 0) {
      const children = CpuAttributor.index(rows);
      for (const [sessionId, subagents] of this.bySession) {
        const running = [...subagents.values()].filter((t) => t.row.state !== "finished");
        if (running.length === 0) continue;
        const cli = this.options.cliPid?.(sessionId) ?? null;
        let credited = new Map<string, number>();
        if (cli !== null) {
          const result = this.cpu.session(
            children,
            cli,
            sampledAt,
            this.tools.get(sessionId) ?? [],
          );
          credited = result.byAgent;
          for (const process of result.ambiguous) {
            const owner = running.find((t) => process.agents.includes(t.row.agentId));
            if (!owner) continue;
            this.logRow(owner, "ambiguous_cpu", wall, {
              detail: { pid: process.pid, tools: process.tools.join(",") },
            });
          }
        }
        for (const t of running) {
          const active = (credited.get(t.row.agentId) ?? 0) >= this.config.cpuLifeMs;
          if (active) this.sign(t, wall, mono);
          t.cpuActive = active;
          dirty.add(t);
          sessions.add(sessionId);
        }
      }
    }
    this.cpu.finish(rows);
    this.evaluate(dirty, mono, wall);
    this.commit(dirty, sessions, wall);
  }

  /**
   * Core start and wake (AD-17): subagents of sessions no longer live end `session_gone`;
   * every other running one re-reads `meta.json` (`finished` ends it `reconciled`, an unreadable
   * file keeps it running) and restarts its silence clock (an open episode ends `reset`).
   */
  reconcile(): void {
    const now = this.clock.wall();
    const mono = this.clock.mono();
    const dirty = new Set<Tracked>();
    const sessions = new Set<string>();
    for (const t of [...this.tracked.values()]) {
      if (t.row.state === "finished") continue;
      const entry = this.options.roster.entry(t.row.sessionId);
      if (!entry?.record.live) {
        this.finish(t, "session_gone", now);
        dirty.add(t);
        sessions.add(t.row.sessionId);
        continue;
      }
      this.readMeta(t, now, true);
      // The clock restarts at core start and wake: time asleep or with the hub down never
      // counts, and a reconcile never flags (AD-64).
      if ((t.row.state as SubagentState) !== "finished") this.restartClock(t, now, mono);
      dirty.add(t);
      sessions.add(t.row.sessionId);
    }
    this.commit(dirty, sessions, now);
  }

  // ---- hooks -------------------------------------------------------------------------------

  private onHook(signal: HookSignal, dirty: Set<Tracked>, sessions: Set<string>): void {
    const { meta } = signal;
    const entry = this.options.roster.entry(meta.session_id);
    if (!entry) return;
    const live = entry.record.live;
    this.recordTool(signal);
    if (signal.event === "SubagentStart") {
      if (meta.agent_id !== undefined && live)
        this.trackStart(signal, entry.record.projectId, dirty);
    } else if (meta.agent_id !== undefined) {
      const t = this.get(meta.session_id, meta.agent_id);
      if (t) this.agentHook(t, signal, live, dirty);
    } else if (live || signal.event === "Stop") {
      this.mainHook(signal, dirty);
    }
    for (const t of dirty) sessions.add(t.row.sessionId);
  }

  private trackStart(signal: HookSignal, projectId: string, dirty: Set<Tracked>): void {
    const { meta, at } = signal;
    const agentId = meta.agent_id;
    if (agentId === undefined) return;
    const now = at.wall;
    const existing = this.get(meta.session_id, agentId);
    if (existing) {
      // A repeated start of a known agent: a reopen of its row, never a new subagent.
      if (existing.row.state === "finished") {
        existing.row.state = "running";
        existing.row.endedAt = null;
        existing.row.endReason = null;
        this.setActivity(existing, "working", null, now);
        this.options.log.info("subagent_reopened", { sessionId: meta.session_id, agentId });
        this.logRow(existing, "reopened", now, { from: "finished", to: "running" });
      }
      this.sign(existing, now, at.mono);
      dirty.add(existing);
      return;
    }
    const claim = claimPending(this.pending.get(meta.session_id) ?? [], at.mono);
    this.pending.set(meta.session_id, claim.rest);
    const call = claim.call;
    const row: SubagentRow = {
      sessionId: meta.session_id,
      agentId,
      projectId,
      agentType: (meta.agent_type ?? "unknown").slice(0, AGENT_TYPE_MAX),
      shape: shapeOfCall(call?.runInBackground ?? null),
      parentToolUseId: call?.toolUseId ?? null,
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
      transcriptPath: meta.transcript_path ?? null,
    };
    const t: Tracked = {
      row,
      confirmed: false,
      openTools: new Map(),
      activity: { kind: "thinking", since: now, tool: null },
      metaWarned: false,
      lastSignMono: at.mono,
      episode: null,
      metricId: null,
      permissionOpen: false,
      seenWait: false,
      paused: false,
      cpuActive: false,
      traceSize: null,
      longLogged: new Set(),
      closedTools: new Set(),
      askInFlight: false,
      afterReconcile: false,
    };
    this.add(t);
    this.options.log.info("subagent_tracked", { sessionId: row.sessionId, agentId });
    this.logRow(t, "tracked", now, { to: "running" });
    // The file usually appears within 2 s: read now, else the next tick.
    this.readMeta(t, now, false);
    dirty.add(t);
  }

  private agentHook(t: Tracked, signal: HookSignal, live: boolean, dirty: Set<Tracked>): void {
    const { meta, at } = signal;
    const now = at.wall;
    if (signal.event === "SubagentStop") {
      // Ends it for good, also when another signal ended it first.
      this.finish(t, "stopped", now, true);
      dirty.add(t);
      return;
    }
    if (t.row.state === "finished") {
      if (!live || !reopensOnHook(t.row.state, t.row.endReason)) return;
      t.row.state = "running";
      t.row.endedAt = null;
      t.row.endReason = null;
      this.options.log.info("subagent_reopened", {
        sessionId: t.row.sessionId,
        agentId: t.row.agentId,
      });
      this.logRow(t, "reopened", now, { from: "finished", to: "running" });
    }
    this.sign(t, now, at.mono);
    const toolUseId = meta.tool_use_id;
    switch (signal.event) {
      case "PreToolUse":
        // Async hooks can arrive out of order: a tool already closed stays closed.
        if (
          toolUseId !== undefined &&
          meta.tool_name !== undefined &&
          !t.closedTools.has(toolUseId)
        ) {
          t.openTools.set(toolUseId, { name: meta.tool_name, since: now });
        }
        break;
      case "PostToolUse":
      case "PostToolUseFailure":
      case "PermissionDenied":
        if (toolUseId !== undefined) {
          t.openTools.delete(toolUseId);
          t.closedTools.add(toolUseId);
          if (t.closedTools.size > CLOSED_TOOLS_MAX) {
            const oldest = t.closedTools.values().next().value;
            if (oldest !== undefined) t.closedTools.delete(oldest);
          }
        }
        // The user's answer ends the pause (AD-64); `evaluate` then sets `lastSign` to its end.
        // Another own tool may still wait in its own prompt, so only the last end clears it.
        if (signal.event === "PermissionDenied" || t.openTools.size === 0) {
          t.permissionOpen = false;
        }
        break;
      case "PermissionRequest":
        t.permissionOpen = true;
        this.setActivity(t, "waiting", meta.tool_name ?? null, now);
        dirty.add(t);
        return;
      default:
        break;
    }
    this.syncOpenTool(t);
    this.setActivity(t, t.permissionOpen ? "waiting" : "working", t.row.openToolName, now);
    dirty.add(t);
  }

  private mainHook(signal: HookSignal, dirty: Set<Tracked>): void {
    const { meta, at } = signal;
    const sessionId = meta.session_id;
    const extra = signal.subagent;
    // The main agent's turn: `Stop` ends it, any other main-agent activity starts it again.
    const wasEnded = this.turnEnded.get(sessionId) === true;
    const ended = signal.event === "Stop";
    if (ended !== wasEnded && (ended || MAIN_ACTIVITY.has(signal.event))) {
      this.turnEnded.set(sessionId, ended);
      this.markAskDirty(sessionId, dirty);
    }
    switch (signal.event) {
      case "PreToolUse": {
        if (extra?.runInBackground === undefined || meta.tool_use_id === undefined) return;
        this.openCallsOf(sessionId).add(meta.tool_use_id);
        this.markAskDirty(sessionId, dirty);
        // `SubagentStart` may have arrived first: link the call to the latest unlinked subagent.
        const early = this.of(sessionId)
          .filter(
            (t) =>
              t.row.state !== "finished" &&
              t.row.parentToolUseId === null &&
              !t.confirmed &&
              at.wall - t.row.startedAt <= LINK_WINDOW_MS,
          )
          .sort((a, b) => b.row.startedAt - a.row.startedAt)[0];
        if (early) {
          early.row.parentToolUseId = meta.tool_use_id;
          early.row.shape = shapeOfCall(extra.runInBackground);
          dirty.add(early);
          return;
        }
        const list = this.pending.get(sessionId) ?? [];
        list.push({
          toolUseId: meta.tool_use_id,
          runInBackground: extra.runInBackground,
          atMono: at.mono,
        });
        this.pending.set(sessionId, list.slice(-PENDING_MAX));
        return;
      }
      case "PostToolUse":
      case "PostToolUseFailure": {
        const id = meta.tool_use_id;
        if (id === undefined) return;
        if (this.openAgentCalls.get(sessionId)?.delete(id)) this.markAskDirty(sessionId, dirty);
        const list = this.pending.get(sessionId);
        if (list)
          this.pending.set(
            sessionId,
            list.filter((call) => call.toolUseId !== id),
          );
        const agentCall = meta.tool_name === undefined || AGENT_TOOL_NAMES.has(meta.tool_name);
        for (const t of this.of(sessionId)) {
          if (t.row.state === "finished") continue;
          if (agentCall && !t.confirmed) this.readMeta(t, at.wall, false);
          if (endsOnParentReturn({ ...t.row, confirmed: t.confirmed }, id)) {
            this.finish(t, returnReason(extra?.isInterrupt === true), at.wall);
            dirty.add(t);
          }
        }
        return;
      }
      case "Stop": {
        if (this.openAgentCalls.get(sessionId)?.size) {
          this.openAgentCalls.delete(sessionId);
          this.markAskDirty(sessionId, dirty);
        }
        const tasks = extra?.backgroundTasks ?? null;
        if (tasks === null) return;
        const listed = new Set(tasks.map((task) => task.id));
        for (const t of this.of(sessionId)) {
          if (omittedByStop(t.row, listed)) {
            this.finish(t, "reconciled", at.wall);
            dirty.add(t);
          }
        }
        return;
      }
      default:
        return;
    }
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
      this.sign(t, wall, mono);
      this.setActivity(t, paused ? "waiting" : "working", t.row.openToolName, wall);
    }
    if (!paused) this.silence(t, mono, wall);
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
    this.logRow(t, "silence_start", wall, {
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
    this.logRow(t, "flagged", wall, {
      episodeId: episode.episodeId,
      from,
      to: "flagged_stuck",
      reason,
      detail: { tool: t.row.openToolName },
    });
  }

  /** A sign of life: the clock restarts, and an open silence episode ends `recovered`. */
  private sign(t: Tracked, wall: number, mono: number): void {
    t.afterReconcile = false;
    t.row.lastSignAt = wall;
    if (mono > t.lastSignMono) t.lastSignMono = mono;
    const state = t.row.state;
    if (state === "silent" || state === "status_asked" || state === "flagged_stuck") {
      this.endEpisode(t, wall, "recovered", "cleared");
    }
  }

  /** Core start and wake: the clock restarts and an open episode ends `reset` (AD-64). */
  private restartClock(t: Tracked, wall: number, mono: number): void {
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
    this.logRow(t, kind, at, { episodeId: episode?.episodeId ?? null, from, to: "running" });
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
    this.logRow(t, "long_running", wall, { detail: { tool: oldest[1].name } });
  }

  /** One `stat` of the trace file; growth since the last tick is a sign of life. */
  private traceSign(t: Tracked, wall: number, mono: number): void {
    if (t.row.transcriptPath === null) return;
    const size = this.options.files.traceSize({
      transcriptPath: t.row.transcriptPath,
      sessionId: t.row.sessionId,
      agentId: t.row.agentId,
    });
    if (size === null) return;
    if (t.traceSize !== null && size > t.traceSize) this.sign(t, wall, mono);
    t.traceSize = size;
  }

  // ---- status ask (AD-66) -------------------------------------------------------------------

  /** Re-publishes the `ask` of the session's silent or flagged subagents after a parent change. */
  private markAskDirty(sessionId: string, dirty: Set<Tracked>): void {
    for (const t of this.of(sessionId)) {
      const state = t.row.state;
      if (state === "silent" || state === "status_asked" || state === "flagged_stuck") dirty.add(t);
    }
  }

  private openCallsOf(sessionId: string): Set<string> {
    let set = this.openAgentCalls.get(sessionId);
    if (!set) {
      set = new Set();
      this.openAgentCalls.set(sessionId, set);
    }
    return set;
  }

  /** The AD-66 decision for one subagent from what the roster and the domain know now. */
  private decide(t: Tracked, origin: "manual" | "auto"): AskDecision {
    const { roster, asks } = this.options;
    const sessionId = t.row.sessionId;
    const record = roster.entry(sessionId)?.record;
    const ep = t.episode;
    return askDecision({
      origin,
      shape: t.row.shape,
      state: t.row.state,
      episodeAsked: ep !== null && ep.outcome === null && ep.askedAt !== null,
      inFlight: t.askInFlight,
      live: record?.live ?? false,
      sessionState: record?.state ?? "ended",
      turnEnded: this.turnEnded.get(sessionId) === true,
      steer: record ? roster.steer(record) : { message: false, reason: "not_live" },
      openAgentCall: (this.openAgentCalls.get(sessionId)?.size ?? 0) > 0,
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
    this.logRow(t, value ? "false_alarm" : "false_alarm_undone", wall, {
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
    this.logRow(t, "ask_skipped", wall, {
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
      const send = this.options.send;
      if (!send) {
        result = refuse(502, ErrorCodes.channelFailed, "The session host did not answer.");
      } else {
        const text = askText({
          agentType: t.row.agentType,
          startedAt: t.row.startedAt,
          silentMs: Math.max(0, this.clock.mono() - t.lastSignMono),
        });
        try {
          result = await send(t.row.sessionId, text);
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
      this.logRow(t, "ask_sent", wall, { episodeId, from, to: t.row.state, detail });
      return;
    }
    this.logRow(t, "ask_sent", wall, { episodeId, detail });
  }

  /** Writes and publishes one subagent after an ask finished (outside any observation). */
  private commitOne(t: Tracked): void {
    try {
      this.commit(new Set([t]), new Set([t.row.sessionId]), this.clock.wall());
    } catch (error) {
      this.options.log.error("subagent_ask_failed", { name: errorName(error) });
    }
  }

  // ---- tool records (CPU attribution) -----------------------------------------------------

  private recordOf(sessionId: string): ToolRecord[] {
    let list = this.tools.get(sessionId);
    if (!list) {
      list = [];
      this.tools.set(sessionId, list);
    }
    return list;
  }

  /** Every `PreToolUse` and its end of any agent of a known session, for the attribution. */
  private recordTool(signal: HookSignal): void {
    const { meta, at } = signal;
    const id = meta.tool_use_id;
    if (id === undefined) return;
    const list = this.recordOf(meta.session_id);
    if (signal.event === "PreToolUse") {
      if (meta.tool_name === undefined || list.some((record) => record.toolUseId === id)) return;
      list.push({
        toolUseId: id,
        agentId: meta.agent_id ?? null,
        name: meta.tool_name,
        startWall: at.wall,
        endWall: null,
      });
      while (list.length > TOOL_RECORDS_MAX) {
        const closed = list.findIndex((record) => record.endWall !== null);
        if (closed < 0) break;
        list.splice(closed, 1);
      }
    } else if (
      signal.event === "PostToolUse" ||
      signal.event === "PostToolUseFailure" ||
      signal.event === "PermissionDenied"
    ) {
      const record = list.find((r) => r.toolUseId === id);
      if (record && record.endWall === null) record.endWall = at.wall;
    }
  }

  /** A finished subagent's open tools end with it (its processes credit nobody). */
  private closeRecords(t: Tracked, now: number): void {
    for (const record of this.tools.get(t.row.sessionId) ?? []) {
      if (record.agentId === t.row.agentId && record.endWall === null) record.endWall = now;
    }
  }

  // ---- log ---------------------------------------------------------------------------------

  private newId(prefix: "epi" | "wdg"): string {
    return this.options.newId?.(prefix) ?? `${prefix}_${ulid()}`;
  }

  /** Queues one `watchdog_events` row; it is written with the next commit (AD-67). */
  private logRow(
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

  private endSession(
    sessionId: string,
    now: number,
    dirty: Set<Tracked>,
    sessions: Set<string>,
  ): void {
    this.pending.delete(sessionId);
    this.openAgentCalls.delete(sessionId);
    this.turnEnded.delete(sessionId);
    this.tools.delete(sessionId);
    for (const t of this.of(sessionId)) {
      if (t.row.state === "finished") continue;
      this.finish(t, "session_gone", now);
      dirty.add(t);
      sessions.add(sessionId);
    }
  }

  private finish(t: Tracked, reason: SubagentEndReason, now: number, force = false): void {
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
    this.closeRecords(t, now);
    this.syncOpenTool(t);
    if (was !== "finished") {
      this.logRow(t, "finished", now, {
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
  private syncOpenTool(t: Tracked): void {
    let latest: [string, OpenTool] | null = null;
    for (const entry of t.openTools) {
      if (latest === null || entry[1].since >= latest[1].since) latest = entry;
    }
    t.row.openToolUseId = latest?.[0] ?? null;
    t.row.openToolName = latest?.[1].name ?? null;
    t.row.openToolStartedAt = latest?.[1].since ?? null;
  }

  private setActivity(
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

  /**
   * Reads `meta.json` and applies it. Returns true when the row changed. With `atReconcile` a
   * `finished: true` ends the subagent (`reconciled`); a tick or a start never does.
   */
  private readMeta(t: Tracked, now: number, atReconcile: boolean): boolean {
    const { row } = t;
    if (row.transcriptPath === null) return false;
    const meta = this.options.files.readMeta({
      transcriptPath: row.transcriptPath,
      sessionId: row.sessionId,
      agentId: row.agentId,
    });
    if (meta === null) {
      if (!t.metaWarned && !t.confirmed) {
        t.metaWarned = true;
        this.options.log.debug("subagent_meta_unreadable", {
          sessionId: row.sessionId,
          agentId: row.agentId,
        });
      }
      return false;
    }
    this.noteKeys(meta);
    let changed = false;
    const link = confirmLink(
      { shape: row.shape, parentToolUseId: row.parentToolUseId, confirmed: t.confirmed },
      meta,
    );
    if (link.shape !== row.shape || link.parentToolUseId !== row.parentToolUseId) changed = true;
    if (link.confirmed !== t.confirmed) changed = true;
    row.shape = link.shape;
    row.parentToolUseId = link.parentToolUseId;
    t.confirmed = link.confirmed;
    if (atReconcile && meta.finished && row.state !== "finished") {
      this.finish(t, "reconciled", now);
      changed = true;
    }
    return changed;
  }

  private noteKeys(meta: SubagentMeta): void {
    const sorted = [...meta.keys].sort();
    const id = sorted.join(",");
    if (this.keySets.has(id) || this.keySets.size >= META_KEY_SETS_MAX) return;
    this.keySets.set(id, sorted);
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

  private get(sessionId: string, agentId: string): Tracked | undefined {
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
      ...this.bySession.keys(),
      ...this.publishedCounts.keys(),
      ...this.pending.keys(),
      ...this.openAgentCalls.keys(),
      ...this.turnEnded.keys(),
      ...this.tools.keys(),
      ...this.waitingPermission.keys(),
    ]);
    let subagents = 0;
    let sessions = 0;
    for (const sessionId of sessionIds) {
      const entry = this.options.roster.entry(sessionId);
      const group = this.bySession.get(sessionId);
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
    this.bySession.get(t.row.sessionId)?.delete(t.row.agentId);
  }

  private dropSession(sessionId: string): void {
    this.bySession.delete(sessionId);
    this.publishedCounts.delete(sessionId);
    this.pending.delete(sessionId);
    this.openAgentCalls.delete(sessionId);
    this.turnEnded.delete(sessionId);
    this.tools.delete(sessionId);
    this.waitingPermission.delete(sessionId);
  }

  private of(sessionId: string): Tracked[] {
    return [...(this.bySession.get(sessionId)?.values() ?? [])];
  }

  private add(t: Tracked): void {
    this.tracked.set(keyOf(t.row.sessionId, t.row.agentId), t);
    let subagents = this.bySession.get(t.row.sessionId);
    if (!subagents) {
      subagents = new Map();
      this.bySession.set(t.row.sessionId, subagents);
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
