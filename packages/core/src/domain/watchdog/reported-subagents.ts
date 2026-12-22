/**
 * FB-83: subagents another watchdog judged. A plugin that declares `subagents.reported` sends
 * finished summaries (`subagent.report`: the agent's own machine clocks, asks and flags them) and
 * this class only holds and shows them: memory only, no clock, no automatic ask, no
 * `watchdog_events` and no metrics. A manual ask and a false alarm go back through the ops
 * `subagent.ask` and `subagent.falseAlarm`.
 *
 * - A report needs a live session of the provider that is in the roster.
 * - `complete` replaces what is held for the session, else the list adds to it by `agentId`.
 * - A summary that leaves while unfinished is sent once more as finished, so no client keeps a
 *   running row: `reconciled` when a report dropped it, `session_gone` with its session.
 * - At most 200 unfinished subagents per session and 1000 per plugin, 500 held per session (the
 *   oldest finished one leaves first).
 */
import {
  ErrorCodes,
  EventTypes,
  type ProviderCapabilities,
  type SubagentCounts,
  type SubagentSummary,
  toTime,
} from "@agent-hub/contract";
import type { EventData, OpArgs, OpName, OpValue } from "@agent-hub/contract/provider/v2";
import { ApiError } from "../../api/errors.ts";
import type { EventBus } from "../../events/bus.ts";
import type { Roster } from "../roster.ts";
import { countsOf } from "./model.ts";
import { MAX_RUNNING_PER_PLUGIN, MAX_RUNNING_PER_SESSION } from "./plugin-subagents.ts";
import type { AskOutcome, MarkOutcome, WatchdogApi } from "./watchdog.ts";

export const MAX_HELD_PER_SESSION = 500;

export interface ReportedSubagentsOptions {
  bus: EventBus;
  roster: Pick<Roster, "entry" | "isInRoster" | "wireIfInRoster">;
  capabilities: (provider: string) => ProviderCapabilities | null;
  gateway: () => {
    call<O extends OpName>(
      target: { sessionId: string },
      op: O,
      args: OpArgs<O>,
    ): Promise<OpValue<O>>;
  };
  /** One log line per provider, event and code (the caller dedupes). */
  drop: (provider: string, ev: string, code: string) => void;
  /** False: a status ask cannot be passed on to this provider yet, so none is offered. */
  canAsk?: (provider: string) => boolean;
  now?: () => number;
}

interface Held {
  provider: string;
  projectId: string;
  items: Map<string, SubagentSummary>;
}

type Refusal = Extract<AskOutcome, { ok: false }>;

const running = (s: SubagentSummary): boolean => s.state !== "finished";

function refusal(error: unknown): Refusal {
  if (!(error instanceof ApiError)) throw error;
  return {
    ok: false,
    status: error.statusCode,
    code: error.code,
    message: error.message,
    ...(error.details ? { details: error.details } : {}),
  };
}

const UNKNOWN: Refusal = {
  ok: false,
  status: 404,
  code: ErrorCodes.subagentNotFound,
  message: "Unknown subagent.",
};

export class ReportedSubagents implements WatchdogApi {
  private readonly options: ReportedSubagentsOptions;
  private readonly now: () => number;
  private readonly sessions = new Map<string, Held>();
  /** The last published counts per session (JSON). */
  private readonly publishedCounts = new Map<string, string>();

  constructor(options: ReportedSubagentsOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
  }

  /**
   * What is held for a session. A removed project takes its sessions out of the roster without a
   * session change, and they may come back under another project: what was held for them goes.
   */
  private heldOf(sessionId: string): Held | undefined {
    const held = this.sessions.get(sessionId);
    if (held === undefined) return undefined;
    if (this.options.roster.entry(sessionId)?.record.projectId === held.projectId) return held;
    this.sessions.delete(sessionId);
    this.publishedCounts.delete(sessionId);
    return undefined;
  }

  /** The session's subagents are this source's: its provider reports them. */
  serves(sessionId: string): boolean {
    const provider = this.options.roster.entry(sessionId)?.record.provider;
    return (
      provider !== undefined && this.options.capabilities(provider)?.subagents?.reported === true
    );
  }

  /** `subagent.report`; `sessionId` is the core's id. */
  report(provider: string, sessionId: string, data: EventData<"subagent.report">): void {
    const { roster, drop } = this.options;
    const entry = roster.entry(sessionId);
    const now = this.now();
    if (
      entry === undefined ||
      entry.record.provider !== provider ||
      !roster.isInRoster(sessionId, now)
    ) {
      drop(provider, "subagent.report", "session_unknown");
      return;
    }
    if (!entry.record.live) {
      drop(provider, "subagent.report", "session_not_live");
      return;
    }
    const { projectId } = entry.record;
    const held = this.heldOf(sessionId) ?? { provider, projectId, items: new Map() };
    this.sessions.set(sessionId, held);
    const changed: SubagentSummary[] = [];
    if (data.complete) {
      const named = new Set(data.summaries.map((s) => s.agentId));
      for (const [agentId, item] of held.items) {
        if (named.has(agentId)) continue;
        held.items.delete(agentId);
        if (running(item)) changed.push(this.ended(item, "reconciled", now));
      }
    }
    let { inSession, inPlugin } = this.runningNow(provider, held);
    for (const summary of data.summaries) {
      const item: SubagentSummary = { ...summary, sessionId, projectId };
      if (item.ask.possible && this.options.canAsk?.(provider) === false) {
        item.ask = { possible: false, reason: "no_message_channel" };
      }
      const before = held.items.get(item.agentId);
      const more = Number(running(item)) - Number(before !== undefined && running(before));
      if (
        more > 0 &&
        (inSession >= MAX_RUNNING_PER_SESSION || inPlugin >= MAX_RUNNING_PER_PLUGIN)
      ) {
        drop(provider, "subagent.report", "too_many");
        continue;
      }
      if (before === undefined && held.items.size >= MAX_HELD_PER_SESSION && !evict(held)) {
        drop(provider, "subagent.report", "too_many");
        continue;
      }
      if (before !== undefined && JSON.stringify(before) === JSON.stringify(item)) continue;
      held.items.set(item.agentId, item);
      inSession += more;
      inPlugin += more;
      changed.push(item);
    }
    this.publish(sessionId, changed, now);
    if (held.items.size === 0) {
      this.sessions.delete(sessionId);
      this.publishedCounts.delete(sessionId);
    }
  }

  /** Unfinished subagents of the session and of the whole plugin (counted once per report). */
  private runningNow(provider: string, session: Held): { inSession: number; inPlugin: number } {
    let inSession = 0;
    let inPlugin = 0;
    for (const sessionId of [...this.sessions.keys()]) {
      const held = this.heldOf(sessionId);
      if (held?.provider !== provider) continue;
      const count = [...held.items.values()].filter(running).length;
      inPlugin += count;
      if (held === session) inSession = count;
    }
    return { inSession, inPlugin };
  }

  private ended(
    item: SubagentSummary,
    endReason: "reconciled" | "session_gone",
    now: number,
  ): SubagentSummary {
    return {
      ...item,
      state: "finished",
      endedAt: toTime(now),
      endReason,
      inTool: null,
      longRunning: false,
      silentSince: null,
      ask: { possible: false, reason: "not_silent" },
    };
  }

  private publish(sessionId: string, changed: SubagentSummary[], now: number): void {
    const { bus, roster } = this.options;
    if (!roster.isInRoster(sessionId, now)) return;
    for (const subagent of changed) bus.publish(EventTypes.subagentUpdated, { subagent });
    const counts = JSON.stringify(this.counts(sessionId));
    if (counts === (this.publishedCounts.get(sessionId) ?? JSON.stringify(countsOf([])))) return;
    this.publishedCounts.set(sessionId, counts);
    const session = roster.wireIfInRoster(sessionId, now);
    if (session) bus.publish(EventTypes.sessionUpdated, { session });
  }

  /** The session is not live any more: what was reported for it goes. */
  sessionGone(sessionId: string): void {
    const held = this.sessions.get(sessionId);
    if (held === undefined) return;
    this.sessions.delete(sessionId);
    const now = this.now();
    const left = [...held.items.values()].filter(running);
    this.publish(
      sessionId,
      left.map((item) => this.ended(item, "session_gone", now)),
      now,
    );
    this.publishedCounts.delete(sessionId);
  }

  /** The plugin is off or no longer reports: what it reported goes. */
  providerGone(provider: string): void {
    for (const [sessionId, held] of [...this.sessions]) {
      if (held.provider === provider) this.sessionGone(sessionId);
    }
  }

  // --- WatchdogApi ---------------------------------------------------------------------------

  counts(sessionId: string): SubagentCounts {
    return countsOf([...(this.heldOf(sessionId)?.items.values() ?? [])].map((s) => s.state));
  }

  summaries(now: number): SubagentSummary[] {
    const out: SubagentSummary[] = [];
    for (const sessionId of [...this.sessions.keys()]) {
      const held = this.heldOf(sessionId);
      if (held && this.options.roster.isInRoster(sessionId, now)) out.push(...held.items.values());
    }
    return out;
  }

  republish(sessionId: string): void {
    for (const subagent of this.heldOf(sessionId)?.items.values() ?? []) {
      this.options.bus.publish(EventTypes.subagentUpdated, { subagent });
    }
  }

  async askStatus(sessionId: string, agentId: string): Promise<AskOutcome> {
    if (!this.heldOf(sessionId)?.items.has(agentId)) return UNKNOWN;
    try {
      const value = await this.options
        .gateway()
        .call({ sessionId }, "subagent.ask", { sessionId, agentId });
      return {
        ok: true,
        delivery: value.delivery === "host" ? "host" : "plugin",
        messageId: value.messageId,
      };
    } catch (error) {
      return refusal(error);
    }
  }

  async markFalseAlarm(
    sessionId: string,
    agentId: string,
    episodeId: string,
    value: boolean,
  ): Promise<MarkOutcome> {
    if (!this.heldOf(sessionId)?.items.has(agentId)) return UNKNOWN;
    try {
      await this.options
        .gateway()
        .call({ sessionId }, "subagent.falseAlarm", { sessionId, agentId, episodeId, value });
    } catch (error) {
      return refusal(error);
    }
    // The report may have moved on during the call: mark only the episode that is still shown.
    const items = this.heldOf(sessionId)?.items;
    const item = items?.get(agentId);
    if (items && item?.episode?.episodeId === episodeId && item.episode.falseAlarm !== value) {
      const marked = { ...item, episode: { ...item.episode, falseAlarm: value } };
      items.set(agentId, marked);
      this.publish(sessionId, [marked], this.now());
    }
    return { ok: true, episodeId, falseAlarm: value };
  }
}

/** Drops the oldest finished summary; false when every held one is unfinished. */
function evict(held: Held): boolean {
  for (const [agentId, item] of held.items) {
    if (running(item)) continue;
    held.items.delete(agentId);
    return true;
  }
  return false;
}
