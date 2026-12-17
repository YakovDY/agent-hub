/**
 * Claude's signs of life for the generic subagent watchdog (E04 AD-61 to AD-63, FB-49 AD-108):
 * the hook interpretation (`SubagentStart`, the subagent's own hooks, the main agent's `Agent`
 * calls and `Stop`), the linking of a subagent to its parent's call, `meta.json` reads, the
 * trace-file growth and the CPU attributed to a subagent's own open tool.
 *
 * It owns what only Claude knows (pending `Agent` calls, the main agent's turn, tool records for
 * the CPU attribution, `meta.json` confirmation) and drives the generic half through `SubagentPort`
 * (`domain/watchdog/watchdog.ts`): one batch per entry point, one evaluation and one commit.
 *
 * Linking (AD-61): the main agent's `PreToolUse Agent|Task` is remembered per session; the next
 * `SubagentStart` within 2 s takes the oldest one as a provisional `parentToolUseId` and `shape`;
 * `meta.json` (read at once, else on the next tick) confirms or corrects both. Ending (AD-62):
 * `SubagentStop`; the parent's `PostToolUse` of a confirmed foreground link; the session no
 * longer live; a parent `Stop` that omits a background subagent, or `meta.json` `finished` at a
 * reconcile. A later hook reopens a subagent ended by anything but `SubagentStop`.
 *
 * Signs of life (AD-63): a hook of its own, growth of its trace file by `stat`, CPU of processes
 * attributed by start time to its own open tool.
 */
import type { Clock } from "@agent-hub/core/internal/domain/clock";
import type {
  ParentFacts,
  SubagentPort,
  Tracked,
  WatchdogBatch,
} from "@agent-hub/core/internal/domain/watchdog/watchdog";
import type { Logger } from "@agent-hub/core/internal/log";
import type { SessionRecord } from "@agent-hub/core/internal/store/sessions";
import { AGENT_TOOL_NAMES } from "../hook-ingress/meta.ts";
import type { PsRow } from "../process-probe.ts";
import type { Change } from "../sessions.ts";
import type { HookSignal, Signal } from "../signals.ts";
import type { SubagentFiles, SubagentMeta } from "../transcript/subagent-files.ts";
import { CpuAttributor, type ToolRecord } from "./cpu.ts";
import {
  claimPending,
  confirmLink,
  endsOnParentReturn,
  LINK_WINDOW_MS,
  omittedByStop,
  type PendingCall,
  reopensOnHook,
  returnReason,
  shapeOfCall,
  type WatchdogConfig,
} from "./model.ts";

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

/** What only Claude's half keeps per subagent (created lazily; a reopen never resets it). */
interface ClaudeTracked {
  /** `meta.json` confirmed the link and shape (memory only: re-read on restart). */
  confirmed: boolean;
  /** The unreadable `meta.json` was logged once. */
  metaWarned: boolean;
  /** Trace size at the last tick; null before the first stat. */
  traceSize: number | null;
  /** Own tool calls whose end hook arrived (a late `PreToolUse` of one is ignored). */
  closedTools: Set<string>;
}

/** What the watchdog reads of the session store (the core's roster): a session's record. */
export interface SessionRecords {
  entry(sessionId: string): { record: SessionRecord } | undefined;
}

export interface ClaudeSignsOptions {
  log: Logger;
  roster: SessionRecords;
  files: SubagentFiles;
  config: WatchdogConfig;
  /** The PID of a session's CLI (`roster.cliPid`); no CPU signs when absent or null. */
  cliPid?: (sessionId: string) => number | null;
}

export class ClaudeSubagentSigns {
  private readonly options: ClaudeSignsOptions;
  private readonly port: SubagentPort;
  private readonly state = new WeakMap<Tracked, ClaudeTracked>();
  private readonly pending = new Map<string, PendingCall[]>();
  private readonly keySets = new Map<string, string[]>();
  private readonly tools = new Map<string, ToolRecord[]>();
  private readonly cpu = new CpuAttributor();
  /** Per session: its roster record was `waiting` with `permission_prompt` at the last signal. */
  private readonly waitingPermission = new Map<string, boolean>();
  /** Per session: the main agent's open `Agent` call ids (it is blocked inside a subagent call). */
  private readonly openAgentCalls = new Map<string, Set<string>>();
  /** Per session: the main agent's last turn ended (`Stop`) and no main hook came since. */
  private readonly turnEnded = new Map<string, boolean>();

  constructor(port: SubagentPort, options: ClaudeSignsOptions) {
    this.port = port;
    this.options = options;
  }

  private of(t: Tracked): ClaudeTracked {
    let state = this.state.get(t);
    if (!state) {
      state = { confirmed: false, metaWarned: false, traceSize: null, closedTools: new Set() };
      this.state.set(t, state);
    }
    return state;
  }

  // ---- callbacks the generic half calls back ----------------------------------------------

  /** The ask rule's facts about the parent session. */
  parent(sessionId: string): ParentFacts {
    return {
      turnEnded: this.turnEnded.get(sessionId) === true,
      openAgentCall: (this.openAgentCalls.get(sessionId)?.size ?? 0) > 0,
    };
  }

  /** The approved tool's process can start only at `at`: its open tool calls are ready then. */
  waitEnded(t: Tracked, at: number): void {
    for (const record of this.tools.get(t.row.sessionId) ?? []) {
      if (record.agentId === t.row.agentId && record.endWall === null) record.readyWall = at;
    }
  }

  /** A finished subagent's open tools end with it (its processes credit nobody). */
  finished(t: Tracked, now: number): void {
    for (const record of this.tools.get(t.row.sessionId) ?? []) {
      if (record.agentId === t.row.agentId && record.endWall === null) record.endWall = now;
    }
  }

  /** Session ids this half keeps memory for (the prune sees them). */
  sessionIds(): Iterable<string> {
    return [
      ...this.pending.keys(),
      ...this.openAgentCalls.keys(),
      ...this.turnEnded.keys(),
      ...this.tools.keys(),
      ...this.waitingPermission.keys(),
    ];
  }

  /** The per-session memory of this half, for the tests that assert the prune frees it all. */
  heldMaps(): Record<
    "pending" | "openAgentCalls" | "turnEnded" | "tools" | "waitingPermission",
    ReadonlyMap<string, unknown>
  > {
    return {
      pending: this.pending,
      openAgentCalls: this.openAgentCalls,
      turnEnded: this.turnEnded,
      tools: this.tools,
      waitingPermission: this.waitingPermission,
    };
  }

  /** The core forgot the session. */
  sessionDropped(sessionId: string): void {
    this.pending.delete(sessionId);
    this.openAgentCalls.delete(sessionId);
    this.turnEnded.delete(sessionId);
    this.tools.delete(sessionId);
    this.waitingPermission.delete(sessionId);
  }

  /**
   * Every tick, inside the generic tick: reads `meta.json` of unconfirmed subagents (never ends
   * one from it) and stats the trace file of each running subagent once (growth is a sign of
   * life, AD-63).
   */
  tick(batch: WatchdogBatch): void {
    for (const t of this.port.running()) {
      if (!this.of(t).confirmed) this.readMeta(batch, t, false);
      if (this.options.config.enabled) this.traceSign(batch, t);
    }
  }

  // ---- entry points ------------------------------------------------------------------------

  /** After the generic boot: the open tools of stored subagents keep crediting their CPU. */
  boot(): void {
    for (const [sessionId, subagents] of this.port.bySession()) {
      for (const t of subagents) {
        const { row } = t;
        const tool = row.openToolName;
        const since = row.openToolStartedAt;
        if (row.state !== "finished" && tool !== null && since !== null) {
          // The open tool keeps crediting its CPU after a restart (AD-63, req 7).
          this.recordOf(sessionId).push({
            toolUseId: row.openToolUseId ?? `boot:${row.agentId}`,
            agentId: row.agentId,
            name: tool,
            startWall: since,
            endWall: null,
          });
        }
      }
      this.waitingPermission.set(sessionId, this.waitingOnPermission(sessionId));
    }
  }

  /** The session's roster record is `waiting` on a permission prompt now. */
  private waitingOnPermission(sessionId: string): boolean {
    const record = this.options.roster.entry(sessionId)?.record;
    return record?.state === "waiting" && record.waitingFor === "permission_prompt";
  }

  /** The distinct `meta.json` key sets seen since the core started (names only, for doctor). */
  metaKeys(): string[][] {
    return [...this.keySets.values()].map((keys) => [...keys]);
  }

  /**
   * Observes one signal after the roster applied and published it: hooks of tracked subagents,
   * the parent's Agent calls, and sessions that left `live`.
   */
  observe(clock: Clock, signal: Signal, changes: readonly Change[]): void {
    const now = signal.kind === "hook" ? signal.at.wall : clock.wall();
    const mono = signal.kind === "hook" ? signal.at.mono : clock.mono();
    const batch = this.port.begin(now, mono);
    if (signal.kind === "hook" && changes.some((change) => change.kind === "hookSeen")) {
      this.onHook(signal, batch);
    }
    for (const change of changes) {
      if (change.kind !== "session") continue;
      const { record } = change;
      // FB-59: back in the roster; a client dropped its subagents when it left.
      if (change.event === "added") this.port.republish(record.sessionId);
      if (!record.live) {
        this.pending.delete(record.sessionId);
        this.openAgentCalls.delete(record.sessionId);
        this.turnEnded.delete(record.sessionId);
        this.tools.delete(record.sessionId);
        this.port.endSession(batch, record.sessionId);
        this.waitingPermission.delete(record.sessionId);
        continue;
      }
      // The parent's state, holder or steer may have changed: `ask` is re-published.
      this.port.askChanged(batch, record.sessionId);
      // Approving in a terminal or an IDE sends no hook: the roster record leaving
      // `waiting`/`permission_prompt` ends every subagent pause of that session (AD-64).
      const waiting = record.state === "waiting" && record.waitingFor === "permission_prompt";
      const was = this.waitingPermission.get(record.sessionId) ?? false;
      this.waitingPermission.set(record.sessionId, waiting);
      // A hook of the subagent itself decides in `agentHook` (its own PostToolUse may leave
      // another own tool's prompt open); the roster leaving the wait through a poll or a probe
      // is the only sign a terminal or an IDE gives.
      if (was && !waiting && signal.kind !== "hook") {
        for (const t of this.port.of(record.sessionId)) {
          if (t.row.state === "finished" || !t.permissionOpen) continue;
          this.port.endWait(batch, t);
          batch.dirty.add(t);
          batch.sessions.add(record.sessionId);
        }
      }
    }
    this.port.end(batch, { evaluate: true });
  }

  /**
   * One `ps` sample from the process probe (the one existing call, `etime` included): processes
   * attributed by start time to a subagent's own open tool that grew by at least
   * `watchdogCpuLifeMs` are a sign of life for it (AD-63). Then every silence clock is evaluated.
   */
  cpuSample(clock: Clock, rows: readonly PsRow[], sampledAt: number): void {
    const wall = clock.wall();
    const mono = clock.mono();
    const batch = this.port.begin(wall, mono);
    const bySession = this.port.bySession();
    if (this.options.config.enabled && bySession.size > 0) {
      const children = CpuAttributor.index(rows);
      for (const [sessionId, subagents] of bySession) {
        const running = subagents.filter((t) => t.row.state !== "finished");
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
            this.port.log(owner, "ambiguous_cpu", wall, {
              detail: { pid: process.pid, tools: process.tools.join(",") },
            });
          }
        }
        for (const t of running) {
          const active = (credited.get(t.row.agentId) ?? 0) >= this.options.config.cpuLifeMs;
          this.port.cpu(batch, t, active);
          batch.dirty.add(t);
          batch.sessions.add(sessionId);
        }
      }
    }
    this.cpu.finish(rows);
    this.port.end(batch, { evaluate: true });
  }

  /**
   * Core start and wake (AD-17): subagents of sessions no longer live end `session_gone`;
   * every other running one re-reads `meta.json` (`finished` ends it `reconciled`, an unreadable
   * file keeps it running) and restarts its silence clock (an open episode ends `reset`).
   */
  reconcile(clock: Clock): void {
    const batch = this.port.begin(clock.wall(), clock.mono());
    for (const t of this.port.running()) {
      const entry = this.options.roster.entry(t.row.sessionId);
      if (!entry?.record.live) {
        this.port.finish(batch, t, "session_gone");
        batch.dirty.add(t);
        batch.sessions.add(t.row.sessionId);
        continue;
      }
      this.readMeta(batch, t, true);
      // The clock restarts at core start and wake: time asleep or with the hub down never
      // counts, and a reconcile never flags (AD-64).
      if (t.row.state !== "finished") this.port.restartClock(batch, t);
      batch.dirty.add(t);
      batch.sessions.add(t.row.sessionId);
    }
    this.port.end(batch, { evaluate: false });
  }

  // ---- hooks -------------------------------------------------------------------------------

  private onHook(signal: HookSignal, batch: WatchdogBatch): void {
    const { meta } = signal;
    const entry = this.options.roster.entry(meta.session_id);
    if (!entry) return;
    const live = entry.record.live;
    this.recordTool(signal);
    if (signal.event === "SubagentStart") {
      if (meta.agent_id !== undefined && live)
        this.trackStart(signal, entry.record.projectId, batch);
    } else if (meta.agent_id !== undefined) {
      const t = this.port.get(meta.session_id, meta.agent_id);
      if (t) this.agentHook(t, signal, live, batch);
    } else if (live || signal.event === "Stop") {
      this.mainHook(signal, batch);
    }
    for (const t of batch.dirty) batch.sessions.add(t.row.sessionId);
  }

  private trackStart(signal: HookSignal, projectId: string, batch: WatchdogBatch): void {
    const { meta, at } = signal;
    const agentId = meta.agent_id;
    if (agentId === undefined) return;
    const existing = this.port.get(meta.session_id, agentId);
    if (existing) {
      // A repeated start of a known agent: a reopen of its row, never a new subagent.
      if (existing.row.state === "finished") {
        this.port.reopen(batch, existing, { activity: true });
      }
      this.port.sign(batch, existing);
      batch.dirty.add(existing);
      return;
    }
    const claim = claimPending(this.pending.get(meta.session_id) ?? [], at.mono);
    this.pending.set(meta.session_id, claim.rest);
    const call = claim.call;
    const t = this.port.track(batch, {
      sessionId: meta.session_id,
      agentId,
      projectId,
      agentType: (meta.agent_type ?? "unknown").slice(0, AGENT_TYPE_MAX),
      shape: shapeOfCall(call?.runInBackground ?? null),
      parentToolUseId: call?.toolUseId ?? null,
      transcriptPath: meta.transcript_path ?? null,
    });
    // The file usually appears within 2 s: read now, else the next tick.
    this.readMeta(batch, t, false);
    batch.dirty.add(t);
  }

  private agentHook(t: Tracked, signal: HookSignal, live: boolean, batch: WatchdogBatch): void {
    const { meta } = signal;
    const own = this.of(t);
    if (signal.event === "SubagentStop") {
      // Ends it for good, also when another signal ended it first.
      this.port.finish(batch, t, "stopped", true);
      batch.dirty.add(t);
      return;
    }
    if (t.row.state === "finished") {
      if (!live || !reopensOnHook(t.row.state, t.row.endReason)) return;
      this.port.reopen(batch, t, { activity: false });
    }
    this.port.sign(batch, t);
    const toolUseId = meta.tool_use_id;
    switch (signal.event) {
      case "PreToolUse":
        // Async hooks can arrive out of order: a tool already closed stays closed.
        if (
          toolUseId !== undefined &&
          meta.tool_name !== undefined &&
          !own.closedTools.has(toolUseId)
        ) {
          this.port.openTool(batch, t, toolUseId, meta.tool_name);
        }
        break;
      case "PostToolUse":
      case "PostToolUseFailure":
      case "PermissionDenied":
        if (toolUseId !== undefined) {
          this.port.closeTool(batch, t, toolUseId);
          own.closedTools.add(toolUseId);
          if (own.closedTools.size > CLOSED_TOOLS_MAX) {
            const oldest = own.closedTools.values().next().value;
            if (oldest !== undefined) own.closedTools.delete(oldest);
          }
        }
        // The user's answer ends the pause (AD-64); `evaluate` then sets `lastSign` to its end.
        // Another own tool may still wait in its own prompt, so only the last end clears it.
        if (signal.event === "PermissionDenied" || t.openTools.size === 0) {
          this.port.waitForUser(batch, t, false);
        }
        break;
      case "PermissionRequest":
        this.port.waitForUser(batch, t, true, meta.tool_name ?? null);
        batch.dirty.add(t);
        return;
      default:
        break;
    }
    this.port.syncOpenTool(t);
    this.port.setActivity(batch, t, t.permissionOpen ? "waiting" : "working", t.row.openToolName);
    batch.dirty.add(t);
  }

  private mainHook(signal: HookSignal, batch: WatchdogBatch): void {
    const { meta, at } = signal;
    const sessionId = meta.session_id;
    const extra = signal.subagent;
    // The main agent's turn: `Stop` ends it, any other main-agent activity starts it again.
    const wasEnded = this.turnEnded.get(sessionId) === true;
    const ended = signal.event === "Stop";
    if (ended !== wasEnded && (ended || MAIN_ACTIVITY.has(signal.event))) {
      this.turnEnded.set(sessionId, ended);
      this.port.askChanged(batch, sessionId);
    }
    switch (signal.event) {
      case "PreToolUse": {
        if (extra?.runInBackground === undefined || meta.tool_use_id === undefined) return;
        this.openCallsOf(sessionId).add(meta.tool_use_id);
        this.port.askChanged(batch, sessionId);
        // `SubagentStart` may have arrived first: link the call to the latest unlinked subagent.
        const early = this.port
          .of(sessionId)
          .filter(
            (t) =>
              t.row.state !== "finished" &&
              t.row.parentToolUseId === null &&
              !this.of(t).confirmed &&
              at.wall - t.row.startedAt <= LINK_WINDOW_MS,
          )
          .sort((a, b) => b.row.startedAt - a.row.startedAt)[0];
        if (early) {
          this.port.link(early, {
            shape: shapeOfCall(extra.runInBackground),
            parentToolUseId: meta.tool_use_id,
          });
          batch.dirty.add(early);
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
        if (this.openAgentCalls.get(sessionId)?.delete(id)) this.port.askChanged(batch, sessionId);
        const list = this.pending.get(sessionId);
        if (list)
          this.pending.set(
            sessionId,
            list.filter((call) => call.toolUseId !== id),
          );
        const agentCall = meta.tool_name === undefined || AGENT_TOOL_NAMES.has(meta.tool_name);
        for (const t of this.port.of(sessionId)) {
          if (t.row.state === "finished") continue;
          if (agentCall && !this.of(t).confirmed) this.readMeta(batch, t, false);
          if (endsOnParentReturn({ ...t.row, confirmed: this.of(t).confirmed }, id)) {
            this.port.finish(batch, t, returnReason(extra?.isInterrupt === true));
            batch.dirty.add(t);
          }
        }
        return;
      }
      case "Stop": {
        if (this.openAgentCalls.get(sessionId)?.size) {
          this.openAgentCalls.delete(sessionId);
          this.port.askChanged(batch, sessionId);
        }
        const tasks = extra?.backgroundTasks ?? null;
        if (tasks === null) return;
        const listed = new Set(tasks.map((task) => task.id));
        for (const t of this.port.of(sessionId)) {
          if (omittedByStop(t.row, listed)) {
            this.port.finish(batch, t, "reconciled");
            batch.dirty.add(t);
          }
        }
        return;
      }
      default:
        return;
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

  /** One `stat` of the trace file; growth since the last tick is a sign of life. */
  private traceSign(batch: WatchdogBatch, t: Tracked): void {
    if (t.row.transcriptPath === null) return;
    const own = this.of(t);
    const size = this.options.files.traceSize({
      transcriptPath: t.row.transcriptPath,
      sessionId: t.row.sessionId,
      agentId: t.row.agentId,
    });
    if (size === null) return;
    if (own.traceSize !== null && size > own.traceSize) this.port.sign(batch, t);
    own.traceSize = size;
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

  // ---- meta.json -----------------------------------------------------------------------------

  /**
   * Reads `meta.json` and applies it. With `atReconcile` a `finished: true` ends the subagent
   * (`reconciled`); a tick or a start never does.
   */
  private readMeta(batch: WatchdogBatch, t: Tracked, atReconcile: boolean): void {
    const { row } = t;
    if (row.transcriptPath === null) return;
    const own = this.of(t);
    const meta = this.options.files.readMeta({
      transcriptPath: row.transcriptPath,
      sessionId: row.sessionId,
      agentId: row.agentId,
    });
    if (meta === null) {
      if (!own.metaWarned && !own.confirmed) {
        own.metaWarned = true;
        this.options.log.debug("subagent_meta_unreadable", {
          sessionId: row.sessionId,
          agentId: row.agentId,
        });
      }
      return;
    }
    this.noteKeys(meta);
    const link = confirmLink(
      { shape: row.shape, parentToolUseId: row.parentToolUseId, confirmed: own.confirmed },
      meta,
    );
    this.port.link(t, { shape: link.shape, parentToolUseId: link.parentToolUseId });
    own.confirmed = link.confirmed;
    if (atReconcile && meta.finished && row.state !== "finished") {
      this.port.finish(batch, t, "reconciled");
    }
  }

  private noteKeys(meta: SubagentMeta): void {
    const sorted = [...meta.keys].sort();
    const id = sorted.join(",");
    if (this.keySets.has(id) || this.keySets.size >= META_KEY_SETS_MAX) return;
    this.keySets.set(id, sorted);
  }
}
