/**
 * The watchdog domain of the Claude provider (E04, FB-49 P3b): a thin facade over the two halves
 * the watchdog was split into. The generic half (`SubagentWatchdog`, `domain/watchdog/`) owns the
 * subagent store, the silence clock, the states, the ask, the flag and the log (AD-108); Claude's
 * half (`ClaudeSubagentSigns`, `./signs.ts`) interprets hooks, links, `meta.json`, the trace and
 * the CPU and feeds the generic half through its in-process port. The facade keeps today's
 * constructor options and public methods, so `main.ts`, the sink and the tests do not change;
 * it goes when Claude is reached through the gateway (P4, P6).
 */
import { type Clock, systemClock, type Timers } from "@agent-hub/core/internal/domain/clock";
import type { AskMetricsApi } from "@agent-hub/core/internal/domain/metrics/asks";
import type { FalseAlarmMetricsApi } from "@agent-hub/core/internal/domain/metrics/false-alarms";
import type { SilenceEpisodesApi } from "@agent-hub/core/internal/domain/metrics/silence";
import {
  type AskOutcome,
  type MarkOutcome,
  SubagentWatchdog,
  subagentKey,
  WATCHDOG_TICK_MS,
  type WatchdogApi,
  type WatchdogCoreOptions,
} from "@agent-hub/core/internal/domain/watchdog/watchdog";
import type { EventBus } from "@agent-hub/core/internal/events/bus";
import type { Logger } from "@agent-hub/core/internal/log";
import type { Db } from "@agent-hub/core/internal/store/db";
import type { PsRow } from "../process-probe.ts";
import type { Change } from "../sessions.ts";
import type { Signal } from "../signals.ts";
import type { SubagentFiles } from "../transcript/subagent-files.ts";
import { DEFAULT_WATCHDOG_CONFIG, type WatchdogConfig } from "./model.ts";
import { ClaudeSubagentSigns } from "./signs.ts";

export { DEFAULT_WATCHDOG_CONFIG, type WatchdogConfig } from "./model.ts";
export { type AskOutcome, type MarkOutcome, subagentKey, WATCHDOG_TICK_MS };

export interface WatchdogOptions {
  db: Db;
  bus: EventBus;
  log: Logger;
  /** The core's roster: the generic half reads its window and wire, this half only records. */
  roster: WatchdogCoreOptions["roster"];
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
  /**
   * FB-49 P12: the sessions this domain serves (the generic half loads only their stored
   * subagents at boot). Absent: every stored subagent.
   */
  owns?: (sessionId: string) => boolean;
}

export class WatchdogDomain implements WatchdogApi {
  private readonly clock: Clock;
  private readonly core: SubagentWatchdog;
  private readonly signs: ClaudeSubagentSigns;

  constructor(options: WatchdogOptions) {
    this.clock = options.clock ?? systemClock;
    const send = options.send;
    this.core = new SubagentWatchdog({
      db: options.db,
      bus: options.bus,
      log: options.log,
      roster: options.roster,
      clock: options.clock,
      timers: options.timers,
      tickMs: options.tickMs,
      config: options.config,
      silence: options.silence,
      asks: options.asks,
      falseAlarms: options.falseAlarms,
      message: send ? (message) => send(message.sessionId, message.text) : undefined,
      parent: (sessionId) => this.signs.parent(sessionId),
      openAgentWaits: options.openAgentWaits,
      newId: options.newId,
      owns: options.owns,
      onTick: (batch) => this.signs.tick(batch),
      onWaitEnded: (t, at) => this.signs.waitEnded(t, at),
      onFinished: (t, at) => this.signs.finished(t, at),
      onSessionDropped: (sessionId) => this.signs.sessionDropped(sessionId),
      extraSessionIds: () => this.signs.sessionIds(),
    });
    this.signs = new ClaudeSubagentSigns(this.core, {
      log: options.log,
      roster: options.roster,
      files: options.files,
      config: options.config ?? DEFAULT_WATCHDOG_CONFIG,
      cliPid: options.cliPid,
    });
  }

  // The maps the memory-bound tests read by name (`prune.test.ts`).
  get tracked(): ReadonlyMap<string, unknown> {
    return this.core.heldMaps().tracked;
  }
  get bySession(): ReadonlyMap<string, unknown> {
    return this.core.heldMaps().bySession;
  }
  get published(): ReadonlyMap<string, unknown> {
    return this.core.heldMaps().published;
  }
  get publishedCounts(): ReadonlyMap<string, unknown> {
    return this.core.heldMaps().publishedCounts;
  }
  get pending(): ReadonlyMap<string, unknown> {
    return this.signs.heldMaps().pending;
  }
  get openAgentCalls(): ReadonlyMap<string, unknown> {
    return this.signs.heldMaps().openAgentCalls;
  }
  get turnEnded(): ReadonlyMap<string, unknown> {
    return this.signs.heldMaps().turnEnded;
  }
  get tools(): ReadonlyMap<string, unknown> {
    return this.signs.heldMaps().tools;
  }
  get waitingPermission(): ReadonlyMap<string, unknown> {
    return this.signs.heldMaps().waitingPermission;
  }

  /** Loads the stored subagents (core start, before any hook). Throws on a store error. */
  boot(): void {
    this.core.boot();
    this.signs.boot();
  }

  /** Starts the meta tick. */
  start(): void {
    this.core.start();
  }

  stop(): void {
    this.core.stop();
  }

  /** `Session.subagentCounts` for the wire session (zeros when it has none). */
  counts(sessionId: string): ReturnType<SubagentWatchdog["counts"]> {
    return this.core.counts(sessionId);
  }

  /** Every tracked subagent of the sessions in the roster window at `now`. */
  summaries(now: number): ReturnType<SubagentWatchdog["summaries"]> {
    return this.core.summaries(now);
  }

  /** FB-59: sends `subagent.updated` for every tracked subagent of a session that entered the roster. */
  republish(sessionId: string): void {
    this.core.republish(sessionId);
  }

  /** The distinct `meta.json` key sets seen since the core started (names only, for doctor). */
  metaKeys(): string[][] {
    return this.signs.metaKeys();
  }

  /**
   * Observes one signal after the roster applied and published it: hooks of tracked subagents,
   * the parent's Agent calls, and sessions that left `live`.
   */
  observe(signal: Signal, changes: readonly Change[]): void {
    this.signs.observe(this.clock, signal, changes);
  }

  /** Every tick: meta reads, trace `stat`s and the evaluation of every silence clock. */
  tick(): void {
    this.core.tick();
  }

  /** One `ps` sample from the process probe: CPU growth of a subagent's own tool is a sign of life. */
  cpuSample(rows: readonly PsRow[], sampledAt: number): void {
    this.signs.cpuSample(this.clock, rows, sampledAt);
  }

  /** Core start and wake (AD-17): see `ClaudeSubagentSigns.reconcile`. */
  reconcile(): void {
    this.signs.reconcile(this.clock);
  }

  /** `subagents.askStatus`: the manual ask (AD-66). */
  askStatus(sessionId: string, agentId: string): Promise<AskOutcome> {
    return this.core.askStatus(sessionId, agentId);
  }

  /** `subagents.markFalseAlarm` (AD-67). */
  markFalseAlarm(
    sessionId: string,
    agentId: string,
    episodeId: string,
    value: boolean,
  ): MarkOutcome {
    return this.core.markFalseAlarm(sessionId, agentId, episodeId, value);
  }
}
