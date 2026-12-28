/**
 * FB-49 P12: the one consumer of the v2 events `attention.*`, `subagent.*` and `turn.*` for every
 * plugin that has no in-process producer of its own. The runtime hands over every event it does
 * not handle itself (`onEvent`, session ids already prefixed); this class checks the plugin's
 * capability (AD-100: an event whose capability the plugin does not declare is dropped) and gives
 * the event to the attention producer, the subagent signs half, the reported subagents (FB-83,
 * `subagents.reported`, which excludes the signs half) or the turn ledger.
 *
 * - One bad event, flood or exception hurts only that plugin: every handler runs under a guard that
 *   logs the provider, the event and a code.
 * - A drop writes one log line per provider, event and code (never ids, keys or content).
 * - When a session stops being live, a plugin goes off or loses the `attention` capability, what the
 *   core holds for it ends (`gone`, `session_gone`).
 */
import type { ProviderCapabilities } from "@agent-hub/contract";
import type { EventData, EventName } from "@agent-hub/contract/provider/v2";
import { PluginAttention } from "../domain/attention/plugin-producer.ts";
import type { AttentionRequests } from "../domain/attention/requests.ts";
import type { PluginTurns } from "../domain/plugin-turns.ts";
import type { Roster } from "../domain/roster.ts";
import type { PluginSubagents } from "../domain/watchdog/plugin-subagents.ts";
import type { ReportedSubagents } from "../domain/watchdog/reported-subagents.ts";
import type { Logger } from "../log.ts";

export interface PluginEventsOptions {
  log: Logger;
  /** The provider keeps its own producers in process: its events here are dropped unread. */
  hasOwnProducer: (provider: string) => boolean;
  /** The plugin's capabilities while it is connected and not off; null otherwise. */
  capabilities: (provider: string) => ProviderCapabilities | null;
  roster: Pick<Roster, "entry" | "isInRoster">;
  requests: Pick<AttentionRequests, "connect">;
  subagents: PluginSubagents;
  /** Absent: `subagent.report` is dropped. */
  reported?: ReportedSubagents;
  turns: PluginTurns;
  /**
   * FB-83: the provider is another computer that cannot be reached now. Its sessions sleep here,
   * but its open requests are held there and stay, until it returns and says what became of them.
   */
  away?: (provider: string) => boolean;
  now?: () => number;
}

/** What `sessionsCommitted` reads of a roster change. */
export type CommittedChange = {
  kind: string;
  event?: string;
  record?: { sessionId: string; live: boolean };
  sessionId?: string;
};

const HANDLED: ReadonlySet<string> = new Set([
  "attention.open",
  "attention.update",
  "attention.resolved",
  "subagent.upsert",
  "subagent.sign",
  "subagent.report",
  "turn.started",
  "turn.ended",
  "message.composed",
]);

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "unknown";
}

export class PluginEvents {
  private readonly options: PluginEventsOptions;
  private readonly attention = new Map<string, PluginAttention>();
  private readonly dropped = new Set<string>();

  constructor(options: PluginEventsOptions) {
    this.options = options;
  }

  /** One log line per provider, event and code. */
  readonly drop = (provider: string, ev: string, code: string): void => {
    const key = `${provider}\u0000${ev}\u0000${code}`;
    if (this.dropped.has(key)) return;
    this.dropped.add(key);
    this.options.log.warn("provider_event_dropped", { provider, ev, code });
  };

  private attentionOf(provider: string): PluginAttention {
    let producer = this.attention.get(provider);
    if (producer === undefined) {
      producer = new PluginAttention({
        provider,
        requests: this.options.requests,
        roster: this.options.roster,
        drop: (ev, code) => this.drop(provider, ev, code),
        ...(this.options.now ? { now: this.options.now } : {}),
      });
      this.attention.set(provider, producer);
    }
    return producer;
  }

  /** The runtime's `onEvent`: events this class does not own are ignored. */
  onEvent(provider: string, ev: EventName, data: Record<string, unknown>): void {
    // Turns and messages are the core's for every plugin, requests and subagents only without a
    // producer of its own.
    const ledger = ev === "message.composed" || ev.startsWith("turn.");
    if (!HANDLED.has(ev) || (!ledger && this.options.hasOwnProducer(provider))) return;
    const caps = this.options.capabilities(provider);
    if (caps === null) return;
    try {
      this.dispatch(provider, ev, data, caps);
    } catch (error) {
      this.options.log.error("provider_event_failed", {
        provider,
        ev,
        name: errorName(error),
      });
    }
  }

  private dispatch(
    provider: string,
    ev: string,
    data: Record<string, unknown>,
    caps: ProviderCapabilities,
  ): void {
    switch (ev) {
      case "attention.open": {
        const open = data as EventData<"attention.open">;
        if (caps.attention?.[open.kind] !== true) {
          this.drop(provider, ev, "capability_absent");
          return;
        }
        this.attentionOf(provider).open(open.sessionId, open);
        return;
      }
      case "attention.update":
      case "attention.resolved": {
        if (caps.attention === undefined) {
          this.drop(provider, ev, "capability_absent");
          return;
        }
        const producer = this.attentionOf(provider);
        if (ev === "attention.update") producer.update(data as EventData<"attention.update">);
        else producer.resolved(data as EventData<"attention.resolved">);
        return;
      }
      case "subagent.report": {
        if (caps.subagents?.reported !== true) {
          this.drop(provider, ev, "capability_absent");
          return;
        }
        const report = data as EventData<"subagent.report">;
        this.options.reported?.report(provider, report.sessionId, report);
        return;
      }
      case "subagent.upsert": {
        if (caps.subagents === undefined || caps.subagents.reported) {
          this.drop(provider, ev, "capability_absent");
          return;
        }
        const upsert = data as EventData<"subagent.upsert">;
        this.options.subagents.upsert(provider, upsert.sessionId, upsert);
        return;
      }
      case "subagent.sign": {
        if (caps.subagents === undefined || caps.subagents.reported) {
          this.drop(provider, ev, "capability_absent");
          return;
        }
        const sign = data as EventData<"subagent.sign">;
        this.options.subagents.sign(provider, sign.sessionId, sign);
        return;
      }
      case "message.composed": {
        const sent = data as EventData<"message.composed">;
        this.options.turns.composed(provider, sent.sessionId, sent.hubMessageId, sent.promptHash);
        return;
      }
      case "turn.started": {
        const turn = data as EventData<"turn.started">;
        this.options.turns.started(provider, turn.sessionId, turn.at, turn.promptHash);
        return;
      }
      case "turn.ended": {
        const turn = data as EventData<"turn.ended">;
        if (turn.mark === false) {
          this.options.turns.ended(provider, turn.sessionId, turn.at, false);
        } else this.options.turns.ended(provider, turn.sessionId, turn.at);
        return;
      }
    }
  }

  /**
   * Roster changes a plugin's signal (or its switch-off) committed: a session that is not live
   * ends its requests, subagents and turn memory. Runs after delivery, like Claude's observers.
   */
  sessionsCommitted(provider: string, changes: readonly CommittedChange[]): void {
    if (this.options.hasOwnProducer(provider)) return;
    for (const change of changes) {
      const sessionId = change.record?.sessionId;
      if (change.kind !== "session" || sessionId === undefined) continue;
      if (change.record?.live) {
        this.guard(provider, "session_live", () =>
          this.options.subagents.sessionLive(sessionId, change.event === "added"),
        );
        if (change.event === "added") {
          this.guard(provider, "session_live", () => this.options.reported?.republish(sessionId));
        }
        continue;
      }
      this.guard(provider, "session_end", () => {
        if (this.options.away?.(provider) !== true) {
          this.attention.get(provider)?.sessionGone(sessionId);
        }
        this.options.subagents.sessionGone(sessionId);
        this.options.reported?.sessionGone(sessionId);
        this.options.turns.sessionGone(sessionId);
      });
    }
  }

  /** A plugin is off or restarting: everything it holds ends `gone` (its sessions went asleep). */
  providerOff(provider: string): void {
    if (this.options.hasOwnProducer(provider)) return;
    this.guard(provider, "off", () => {
      this.attention.get(provider)?.allGone("session_end");
      this.options.reported?.providerGone(provider);
    });
  }

  /**
   * A plugin's capabilities changed: the requests of a withdrawn `attention` end `gone`, and the
   * subagents of a source it no longer is end or leave.
   */
  providerUpdated(provider: string, caps: ProviderCapabilities): void {
    if (this.options.hasOwnProducer(provider)) return;
    this.guard(provider, "capabilities", () => {
      const producer = this.attention.get(provider);
      if (producer !== undefined) {
        for (const kind of ["permission", "question"] as const) {
          if (caps.attention?.[kind] !== true) producer.kindGone(kind, "reconcile");
        }
      }
      if (caps.subagents?.reported !== true) this.options.reported?.providerGone(provider);
      if (caps.subagents === undefined || caps.subagents.reported) {
        this.options.subagents.providerGone(provider);
      } else if (caps.subagents.watchdog === undefined)
        this.options.subagents.watchdogGone(provider);
    });
  }

  private guard(provider: string, ev: string, run: () => void): void {
    try {
      run();
    } catch (error) {
      this.options.log.error("provider_event_failed", { provider, ev, name: errorName(error) });
    }
  }
}
