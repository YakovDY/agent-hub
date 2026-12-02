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
 * Silence, flags and asks come in stories 4.2 to 4.4: here every subagent is `running` or
 * `finished`, and the summary carries neutral values for those fields.
 *
 * Content rule (AD-18): rows and logs hold ids, type, shape, states, times and the open tool's
 * id and name. No `background_tasks` description, tool input, prompt text or trace content.
 */
import {
  EventTypes,
  type SubagentCounts,
  type SubagentEndReason,
  type SubagentSummary,
  toTime,
} from "@agent-hub/contract";
import { AGENT_TOOL_NAMES } from "../../adapters/hook-ingress/meta.ts";
import type { SubagentFiles, SubagentMeta } from "../../adapters/transcript/subagent-files.ts";
import type { EventBus } from "../../events/bus.ts";
import type { Logger } from "../../log.ts";
import { inTransaction } from "../../store/commands.ts";
import type { Db } from "../../store/db.ts";
import { loadSubagents, type SubagentRow, upsertSubagent } from "../../store/subagents.ts";
import { activityKindOf } from "../activity.ts";
import type { Change, Roster } from "../roster.ts";
import {
  type Clock,
  type HookSignal,
  type Signal,
  systemClock,
  systemTimers,
  type Timers,
} from "../signals.ts";
import {
  claimPending,
  confirmLink,
  countsOf,
  endsOnParentReturn,
  LINK_WINDOW_MS,
  omittedByStop,
  type PendingCall,
  reopensOnHook,
  returnReason,
  shapeOfCall,
} from "./model.ts";

/** The meta tick: `meta.json` of unconfirmed subagents is read this often (the probe's rate). */
export const WATCHDOG_TICK_MS = 10_000;

/** Pending `Agent` calls kept per session (a runaway session cannot grow it). */
const PENDING_MAX = 32;

/** `agent_type` values are cut to the contract's bound. */
const AGENT_TYPE_MAX = 128;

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
}

export interface WatchdogOptions {
  db: Db;
  bus: EventBus;
  log: Logger;
  roster: Roster;
  files: SubagentFiles;
  clock?: Clock;
  timers?: Timers;
  /** The meta tick interval; `WATCHDOG_TICK_MS` unless a test shortens it. */
  tickMs?: number;
}

const keyOf = (sessionId: string, agentId: string): string => `${sessionId}\u0000${agentId}`;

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
  private timer: unknown = null;
  private stopped = true;

  constructor(options: WatchdogOptions) {
    this.options = options;
    this.clock = options.clock ?? systemClock;
    this.timers = options.timers ?? systemTimers;
  }

  /** Loads the stored subagents (core start, before any hook). Throws on a store error. */
  boot(): void {
    for (const row of loadSubagents(this.options.db)) {
      const tool = row.openToolName;
      const since = row.openToolStartedAt;
      const openTools = new Map<string, OpenTool>();
      if (row.state !== "finished" && tool !== null && since !== null) {
        openTools.set(row.openToolUseId ?? "", { name: tool, since });
      }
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
      });
      const t = this.get(row.sessionId, row.agentId);
      if (t) this.published.set(keyOf(row.sessionId, row.agentId), JSON.stringify(this.summary(t)));
    }
    for (const sessionId of this.bySession.keys()) {
      this.publishedCounts.set(sessionId, JSON.stringify(this.counts(sessionId)));
    }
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
    if (signal.kind === "hook" && changes.some((change) => change.kind === "hookSeen")) {
      this.onHook(signal, dirty, sessions);
    }
    for (const change of changes) {
      if (change.kind === "session" && !change.record.live) {
        this.endSession(change.record.sessionId, now, dirty, sessions);
      }
    }
    this.commit(dirty, sessions, now);
  }

  /** Reads `meta.json` of every unconfirmed running subagent (never ends one from it). */
  tick(): void {
    const dirty = new Set<Tracked>();
    const sessions = new Set<string>();
    for (const t of this.tracked.values()) {
      if (t.row.state === "finished" || t.confirmed) continue;
      if (this.readMeta(t, this.clock.wall(), false)) {
        dirty.add(t);
        sessions.add(t.row.sessionId);
      }
    }
    this.commit(dirty, sessions, this.clock.wall());
  }

  /**
   * Core start and wake (AD-17): subagents of sessions no longer live end `session_gone`;
   * every other running one re-reads `meta.json` (`finished` ends it `reconciled`, an unreadable
   * file keeps it running).
   */
  reconcile(): void {
    const now = this.clock.wall();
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
      const changed = this.readMeta(t, now, true);
      if (changed) {
        dirty.add(t);
        sessions.add(t.row.sessionId);
      }
    }
    this.commit(dirty, sessions, now);
  }

  // ---- hooks -------------------------------------------------------------------------------

  private onHook(signal: HookSignal, dirty: Set<Tracked>, sessions: Set<string>): void {
    const { meta } = signal;
    const entry = this.options.roster.entry(meta.session_id);
    if (!entry) return;
    const live = entry.record.live;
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
      }
      existing.row.lastSignAt = now;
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
    };
    this.add(t);
    this.options.log.info("subagent_tracked", { sessionId: row.sessionId, agentId });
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
    }
    t.row.lastSignAt = now;
    const toolUseId = meta.tool_use_id;
    switch (signal.event) {
      case "PreToolUse":
        if (toolUseId !== undefined && meta.tool_name !== undefined) {
          t.openTools.set(toolUseId, { name: meta.tool_name, since: now });
        }
        break;
      case "PostToolUse":
      case "PostToolUseFailure":
      case "PermissionDenied":
        if (toolUseId !== undefined) t.openTools.delete(toolUseId);
        break;
      case "PermissionRequest":
        this.setActivity(t, "waiting", meta.tool_name ?? null, now);
        dirty.add(t);
        return;
      default:
        break;
    }
    this.syncOpenTool(t);
    this.setActivity(t, "working", t.row.openToolName, now);
    dirty.add(t);
  }

  private mainHook(signal: HookSignal, dirty: Set<Tracked>): void {
    const { meta, at } = signal;
    const sessionId = meta.session_id;
    const extra = signal.subagent;
    switch (signal.event) {
      case "PreToolUse": {
        if (extra?.runInBackground === undefined || meta.tool_use_id === undefined) return;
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

  // ---- state changes -----------------------------------------------------------------------

  private endSession(
    sessionId: string,
    now: number,
    dirty: Set<Tracked>,
    sessions: Set<string>,
  ): void {
    this.pending.delete(sessionId);
    for (const t of this.of(sessionId)) {
      if (t.row.state === "finished") continue;
      this.finish(t, "session_gone", now);
      dirty.add(t);
      sessions.add(sessionId);
    }
  }

  private finish(t: Tracked, reason: SubagentEndReason, now: number, force = false): void {
    if (t.row.state === "finished" && !force) return;
    t.row.state = "finished";
    t.row.endedAt = now;
    t.row.endReason = reason;
    t.row.lastSignAt = Math.max(t.row.lastSignAt, now);
    t.openTools.clear();
    this.syncOpenTool(t);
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
    if (dirty.size === 0 && sessions.size === 0) return;
    const changed = [...dirty].filter(
      (t) =>
        this.published.get(keyOf(t.row.sessionId, t.row.agentId)) !==
        JSON.stringify(this.summary(t)),
    );
    let written = true;
    if (changed.length > 0) {
      try {
        inTransaction(db, () => {
          for (const t of changed) upsertSubagent(db, t.row);
        });
      } catch (error) {
        // Memory (and so the snapshot) already holds the change: clients still get the events.
        written = false;
        for (const t of changed) this.unwritten.add(t);
        log.error("subagent_write_failed", { code: errorCode(error) });
      }
    }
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
        ? { name: row.openToolName, since: toTime(row.openToolStartedAt), cpuActive: false }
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
      longRunning: false,
      startedAt: toTime(row.startedAt),
      endedAt: row.endedAt === null ? null : toTime(row.endedAt),
      endReason: row.endReason,
      lastSignAt: toTime(row.lastSignAt),
      silentSince: null,
      episode: null,
      ask: { possible: false, reason: "not_silent" },
    };
  }

  // ---- indexes -----------------------------------------------------------------------------

  private get(sessionId: string, agentId: string): Tracked | undefined {
    return this.tracked.get(keyOf(sessionId, agentId));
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

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "unknown";
}

function errorCode(error: unknown): string {
  return String((error as { code?: unknown } | null)?.code ?? "unknown");
}
