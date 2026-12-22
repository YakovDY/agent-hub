/**
 * FB-49 P12: the signs half of the subagent watchdog for provider plugins that have none of their
 * own in-process. A plugin reports its subagents with `subagent.upsert` (a tree, a state, the open
 * tool) and its signs of life with `subagent.sign`; this class turns them into calls of the generic
 * watchdog's `SubagentPort`, the way the Claude half does for hooks. Nothing here knows a provider.
 *
 * Rules (the plan's I/O matrix and design notes):
 * - a plugin sees and changes only subagents of its own sessions; a session the roster does not
 *   hold under the provider, or that is not live (to start or reopen one), drops the event;
 * - first sight `finished` is ignored; `running` after `finished` reopens with a restarted clock;
 *   a change (reopened, a tool opened or closed, shape or type moved) is a sign of life, an
 *   identical repeat is not, so a periodic resync cannot hide silence;
 * - a sign needs a kind the plugin declared and a running subagent, never goes back in time, a
 *   future time is now, the monotonic time moves by the same delay, at most one a second;
 *   `cpu` without `toolBusy` means busy;
 * - a plugin without `subagents.watchdog` has a tree only (`watches`), and with a tool open and no
 *   `cpu` sign time in the tool alone never counts (AD-65);
 * - at most 200 unfinished subagents per session and 1000 per plugin.
 */
import type { ProviderCapabilities, SubagentSummary } from "@agent-hub/contract";
import type { EventData } from "@agent-hub/contract/provider/v2";
import type { Clock } from "../clock.ts";
import type { Roster } from "../roster.ts";
import type { AskSteer } from "./model.ts";
import type { SubagentPort, Tracked, WatchdogApi } from "./watchdog.ts";

export const MAX_RUNNING_PER_SESSION = 200;
export const MAX_RUNNING_PER_PLUGIN = 1000;
/** A sign of one subagent counts at most this often (wall ms of receipt). */
export const SIGN_MIN_INTERVAL_MS = 1_000;

export interface PluginSubagentsOptions {
  port: SubagentPort;
  roster: Pick<Roster, "entry" | "isInRoster">;
  clock: Clock;
  capabilities: (provider: string) => ProviderCapabilities | null;
  /** One log line per provider, event and code (the caller dedupes). */
  drop: (provider: string, ev: string, code: string) => void;
}

const toolId = (name: string): string => `tool:${name}`;

export class PluginSubagents {
  private readonly options: PluginSubagentsOptions;
  private readonly lastSign = new WeakMap<Tracked, number>();

  constructor(options: PluginSubagentsOptions) {
    this.options = options;
  }

  private providerOf(sessionId: string): string | null {
    return this.options.roster.entry(sessionId)?.record.provider ?? null;
  }

  /** `subagent.upsert`; `sessionId` is the core's id. */
  upsert(provider: string, sessionId: string, data: EventData<"subagent.upsert">): void {
    const { port, clock, roster } = this.options;
    const entry = roster.entry(sessionId);
    const now = clock.wall();
    if (
      entry === undefined ||
      entry.record.provider !== provider ||
      !roster.isInRoster(sessionId, now)
    ) {
      this.options.drop(provider, "subagent.upsert", "session_unknown");
      return;
    }
    let t = port.get(sessionId, data.agentId);
    if (t === undefined && data.state === "finished") return;
    const starts = t === undefined || (t.row.state === "finished" && data.state === "running");
    if (starts) {
      if (!entry.record.live) {
        this.options.drop(provider, "subagent.upsert", "session_not_live");
        return;
      }
      if (!this.hasRoom(provider, sessionId)) {
        this.options.drop(provider, "subagent.upsert", "too_many");
        return;
      }
    }
    const batch = port.begin(now, clock.mono());
    let changed = false;
    let reopened = false;
    if (t === undefined) {
      t = port.track(batch, {
        sessionId,
        agentId: data.agentId,
        projectId: entry.record.projectId,
        agentType: data.agentType ?? "agent",
        shape: data.shape ?? "unknown",
        parentToolUseId: data.parentToolUseId ?? null,
        transcriptPath: null,
      });
      this.applyTool(batch, t, data.openTool ?? null);
    } else if (data.state === "finished") {
      port.finish(batch, t, data.endReason ?? "stopped");
    } else {
      if (t.row.state === "finished") {
        port.reopen(batch, t, { activity: true });
        changed = true;
        reopened = true;
      }
      if (data.agentType !== undefined && data.agentType !== t.row.agentType) {
        t.row.agentType = data.agentType;
        batch.dirty.add(t);
        changed = true;
      }
      const shape = data.shape ?? t.row.shape;
      const parent = data.parentToolUseId ?? t.row.parentToolUseId;
      if (shape !== t.row.shape || parent !== t.row.parentToolUseId) {
        port.link(t, { shape, parentToolUseId: parent });
        batch.dirty.add(t);
        changed = true;
      }
      if (data.openTool !== undefined && this.applyTool(batch, t, data.openTool)) changed = true;
      // A reopen restarts the clock: no automatic ask for the first silence after it.
      if (reopened) port.restartClock(batch, t);
      else if (changed) port.sign(batch, t);
    }
    port.end(batch, { evaluate: true });
  }

  /** Moves the open tool to `name`; true when it changed. */
  private applyTool(
    batch: ReturnType<SubagentPort["begin"]>,
    t: Tracked,
    name: string | null,
  ): boolean {
    const current = t.row.openToolName;
    if (current === name) return false;
    if (current !== null) this.options.port.closeTool(batch, t, t.row.openToolUseId ?? "");
    if (name !== null) this.options.port.openTool(batch, t, toolId(name), name);
    this.options.port.syncOpenTool(t);
    this.options.port.setActivity(batch, t, "working", name);
    return true;
  }

  private hasRoom(provider: string, sessionId: string): boolean {
    let inSession = 0;
    let inPlugin = 0;
    for (const t of this.options.port.running()) {
      if (this.providerOf(t.row.sessionId) !== provider) continue;
      inPlugin += 1;
      if (t.row.sessionId === sessionId) inSession += 1;
    }
    return inSession < MAX_RUNNING_PER_SESSION && inPlugin < MAX_RUNNING_PER_PLUGIN;
  }

  /** `subagent.sign`; `sessionId` is the core's id. */
  sign(provider: string, sessionId: string, data: EventData<"subagent.sign">): void {
    const { port, clock } = this.options;
    const signs = this.options.capabilities(provider)?.subagents?.watchdog?.signs ?? [];
    if (!signs.includes(data.kind)) {
      this.options.drop(provider, "subagent.sign", "sign_undeclared");
      return;
    }
    if (this.providerOf(sessionId) !== provider) {
      this.options.drop(provider, "subagent.sign", "session_unknown");
      return;
    }
    const t = port.get(sessionId, data.agentId);
    if (t === undefined || t.row.state === "finished") return;
    const now = clock.wall();
    // An idle CPU sample is no sign of life: it must not use up the second of a real one.
    const idle = data.kind === "cpu" && data.toolBusy === false;
    const last = this.lastSign.get(t);
    if (!idle && last !== undefined && now - last < SIGN_MIN_INTERVAL_MS) return;
    // A future time is now; a sign never moves the clock backwards.
    const at = Math.min(Date.parse(data.at), now);
    if (Number.isNaN(at) || at < t.row.lastSignAt) return;
    if (!idle) this.lastSign.set(t, now);
    const batch = port.begin(at, clock.mono() - (now - at));
    if (data.kind === "cpu") port.cpu(batch, t, data.toolBusy ?? true);
    else port.sign(batch, t);
    port.end(batch, { evaluate: true });
  }

  /**
   * A live session of the plugin changed in the roster: a client that dropped its subagents when
   * the session left gets them again (`added`), else the parent's `ask` is re-published.
   */
  sessionLive(sessionId: string, added: boolean): void {
    const { port, clock } = this.options;
    if (added) {
      port.republish(sessionId);
      return;
    }
    const batch = port.begin(clock.wall(), clock.mono());
    port.askChanged(batch, sessionId);
    port.end(batch, { evaluate: false });
  }

  /** A session is not live any more (or the plugin is off): its running subagents end `session_gone`. */
  sessionGone(sessionId: string): void {
    const { port, clock } = this.options;
    if (!port.of(sessionId).some((t) => t.row.state !== "finished")) return;
    const batch = port.begin(clock.wall(), clock.mono());
    port.endSession(batch, sessionId);
    port.end(batch, { evaluate: false });
  }

  /** The plugin withdrew `subagents.watchdog`: a silent or flagged subagent is only running again. */
  watchdogGone(provider: string): void {
    const { port, clock } = this.options;
    const marked = port
      .running()
      .filter((t) => t.row.state !== "running" && this.providerOf(t.row.sessionId) === provider);
    if (marked.length === 0) return;
    const batch = port.begin(clock.wall(), clock.mono());
    for (const t of marked) port.restartClock(batch, t);
    port.end(batch, { evaluate: false });
  }

  /** The plugin withdrew `subagents`: its running subagents end `reconciled`. */
  providerGone(provider: string): void {
    const { port, clock } = this.options;
    const running = port.running().filter((t) => this.providerOf(t.row.sessionId) === provider);
    if (running.length === 0) return;
    const batch = port.begin(clock.wall(), clock.mono());
    for (const t of running) {
      port.finish(batch, t, "reconciled");
      batch.dirty.add(t);
      batch.sessions.add(t.row.sessionId);
    }
    port.end(batch, { evaluate: false });
  }

  /**
   * Core start and wake (AD-17): subagents of sessions no longer live end `session_gone`; every
   * other running one restarts its silence clock (an open episode ends `reset`).
   */
  reconcile(): void {
    const { port, clock, roster } = this.options;
    const batch = port.begin(clock.wall(), clock.mono());
    for (const t of port.running()) {
      if (!roster.entry(t.row.sessionId)?.record.live) {
        port.finish(batch, t, "session_gone");
      } else {
        port.restartClock(batch, t);
      }
      batch.dirty.add(t);
      batch.sessions.add(t.row.sessionId);
    }
    port.end(batch, { evaluate: false });
  }

  /** The watchdog's `watches`: does the silence clock of this subagent run? */
  watches = (t: Tracked): boolean => {
    const provider = this.providerOf(t.row.sessionId);
    const watchdog =
      provider === null ? undefined : this.options.capabilities(provider)?.subagents?.watchdog;
    if (watchdog === undefined) return false;
    return t.openTools.size === 0 || watchdog.signs.includes("cpu");
  };

  /** The watchdog's `steer`: the ask goes only through a plugin that declares `message`. */
  steer = (sessionId: string, base: AskSteer): AskSteer => {
    const provider = this.providerOf(sessionId);
    const declared = provider !== null && this.options.capabilities(provider)?.message === true;
    return base.message && !declared ? { message: false, reason: "capability_absent" } : base;
  };
}

/**
 * One `WatchdogApi` over the watchdogs: the sessions `isPrimary` names go to `primary`, the ones
 * `reported` serves (FB-83: their provider clocks them itself) to `reported`, every other session
 * to `plugins`. Summaries are merged in the order each one keeps (start time, id).
 */
export function routedWatchdog(options: {
  primary: WatchdogApi;
  plugins: WatchdogApi;
  reported?: WatchdogApi & { serves(sessionId: string): boolean };
  isPrimary: (sessionId: string) => boolean;
}): WatchdogApi {
  const { primary, plugins, reported, isPrimary } = options;
  const of = (sessionId: string): WatchdogApi => {
    if (isPrimary(sessionId)) return primary;
    return reported?.serves(sessionId) ? reported : plugins;
  };
  const order = (a: SubagentSummary, b: SubagentSummary): number =>
    Date.parse(a.startedAt) - Date.parse(b.startedAt) ||
    (a.agentId < b.agentId ? -1 : a.agentId > b.agentId ? 1 : 0);
  return {
    counts: (sessionId) => of(sessionId).counts(sessionId),
    summaries: (now) =>
      [
        ...primary.summaries(now),
        // What the signs half kept from before a provider started to report is not shown twice.
        ...plugins.summaries(now).filter((s) => !reported?.serves(s.sessionId)),
        ...(reported?.summaries(now) ?? []),
      ].sort(order),
    republish: (sessionId) => of(sessionId).republish(sessionId),
    askStatus: (sessionId, agentId) => of(sessionId).askStatus(sessionId, agentId),
    markFalseAlarm: (sessionId, agentId, episodeId, value) =>
      of(sessionId).markFalseAlarm(sessionId, agentId, episodeId, value),
  };
}
