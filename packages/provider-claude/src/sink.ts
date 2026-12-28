/**
 * Applies one Claude signal to the sessions; the core commits what it emitted (FB-49 P4b-2b).
 *
 * `ClaudeSessions.apply` emits the signal's `session.batch`; the core applies and publishes it
 * in the channel's delivery microtask. What the plugin does besides (its ledgers, heartbeats and
 * observers) therefore runs in a microtask queued after `apply` returns, so it sees the committed
 * state: E03's "a request never shows open on a session the reducer has made asleep" holds.
 * The core hands the committed changes back through `sessionsCommitted`.
 *
 * Hook changes: `hookSeen` feeds the field census; `pollSoon` calls the poller's debounced
 * `requestSoon`; `health.updated` carries a new `lastHookAt` when none was published yet or
 * the published one is at least `HOOK_HEALTH_EVERY_MS` older (the 10-minute no-hook banner
 * needs no finer grain, and a heartbeat per hook would flood the replay buffer).
 *
 * After the events: an admitted prompt feeds the prompt ledger, then the census, the heartbeat
 * and the poll request, then the watchdog and the attention domain observe the signal.
 */
import { type Health, toTime } from "@agent-hub/contract";
import type { EventData } from "@agent-hub/contract/provider/v2";
import type { Metrics } from "@agent-hub/core/internal/domain/metrics/index";
import type { EventBus } from "@agent-hub/core/internal/events/bus";
import type { Logger } from "@agent-hub/platform/log";
import type { HookCensus } from "./hook-ingress/census.ts";
import type { Change, ClaudeSessions } from "./sessions.ts";
import type { Signal } from "./signals.ts";
import type { WatchdogDomain } from "./watchdog/domain.ts";

/** `health.updated` for `lastHookAt` at most this often. */
export const HOOK_HEALTH_EVERY_MS = 60_000;

export interface RosterSink {
  roster: ClaudeSessions;
  bus: EventBus;
  log: Logger;
  /** Hook field census (plugin storage key `hookFieldCensus`); absent in tests that need none. */
  census?: HookCensus;
  /** Brings the next poll forward (the poller's `requestSoon`). */
  onPollSoon?: () => void;
  /** `lastHookAt` (wall ms) last published in a `health.updated`; kept by the sink. */
  hookHealth?: { publishedAt: number | null };
  /** Sends `turn.started` and `turn.ended`; absent in tests that count no turns. */
  turn?: <E extends "turn.started" | "turn.ended">(ev: E, data: EventData<E>) => void;
  /** Sends a `health.changed`; absent in tests that need no health. */
  report?: (data: EventData<"health.changed">) => void;
  /** The health last reported, as JSON; kept by the sink. */
  reported?: string;
  /** Freshness origins (the observers' events go out under the signal's origin); absent in tests that need none. */
  metrics?: Metrics;
  /** The subagent watchdog (E04): observes every signal after its changes were published. */
  watchdog?: WatchdogDomain;
  /**
   * The attention domain (E03): sees every signal after the roster and the watchdog, so a
   * request never shows `open` on a session the reducer has made asleep.
   */
  afterApply?: (signal: Signal, changes: Change[]) => void;
  /**
   * Runs the observers once the core has committed the signal's batch. Default `queueMicrotask`
   * (the inline channel delivers by `queueMicrotask` too, FIFO); tests whose emit applies the
   * batch synchronously pass a synchronous scheduler.
   */
  schedule?: (run: () => void) => void;
  /** The core's committed changes of Claude batches, waiting for the next observer run. */
  committed?: Change[];
}

const schedule = (sink: RosterSink, run: () => void): void =>
  (sink.schedule ?? queueMicrotask)(run);

/** The core committed a Claude batch: its changes join the next observer run. */
export function sessionsCommitted(sink: RosterSink, changes: readonly Change[]): void {
  sink.committed = [...(sink.committed ?? []), ...changes];
}

/** Resolves after every observer run scheduled so far (a held permission waits for it). */
export function settled(sink: RosterSink): Promise<void> {
  return new Promise((resolve) => schedule(sink, resolve));
}

/**
 * Runs `run` after every observer run scheduled so far. A source that tells the attention domain
 * something directly goes through here, so it cannot overtake a signal of the same socket read.
 */
export function afterObservers(sink: RosterSink, run: () => void): void {
  schedule(sink, () => {
    try {
      run();
    } catch (error) {
      sink.log.error("observers_failed", {
        signal: "direct",
        name: error instanceof Error ? error.name : "unknown",
      });
    }
  });
}

export function applyAndCommit(sink: RosterSink, signal: Signal): Change[] {
  const changes = sink.roster.apply(signal);
  commitApplied(sink, signal, changes);
  return changes;
}

/**
 * Observes the changes `signal` produced (its own `apply`, or a narrow method) once the core has
 * committed its batch: health first, then the ledgers, the census, the watchdog and attention.
 */
export function commitApplied(sink: RosterSink, signal: Signal, changes: Change[]): void {
  // Freshness: the observers' events count from the signal's origin, as its session events do.
  const origin = sink.metrics?.originOf(signal) ?? null;
  // Health leaves before the observers run: clients get it right after the session events.
  try {
    reportHealth(sink, changes, origin);
  } catch (error) {
    sink.log.error("observers_failed", {
      signal: signal.kind,
      name: error instanceof Error ? error.name : "unknown",
    });
  }
  schedule(sink, () => {
    try {
      sink.bus.withOrigin(origin, () => observe(sink, signal, changes));
    } catch (error) {
      sink.log.error("observers_failed", {
        signal: signal.kind,
        name: error instanceof Error ? error.name : "unknown",
      });
    }
  });
}

function observe(sink: RosterSink, signal: Signal, own: Change[]): void {
  const { roster } = sink;
  const committed = sink.committed ?? [];
  sink.committed = [];
  const changes = [...own, ...committed];
  if (
    sink.turn &&
    signal.kind === "hook" &&
    signal.promptSha256 !== undefined &&
    // FB-54: a task notification is the agent's own wake-up, not a user prompt (AD-46).
    signal.background?.notification !== true &&
    changes.some((change) => change.kind === "hookSeen")
  ) {
    // AD-46: the hub matches an admitted prompt with its own messages, else counts an answer
    // given elsewhere.
    if (roster.entry(signal.meta.session_id) !== undefined) {
      sink.turn("turn.started", {
        sessionId: signal.meta.session_id,
        at: toTime(signal.at.wall),
        promptHash: signal.promptSha256,
      });
    }
  }
  if (
    sink.turn &&
    signal.kind === "hook" &&
    signal.event === "Stop" &&
    changes.some((change) => change.kind === "hookSeen")
  ) {
    // FB-74: a main-agent `Stop` closes one turn. The unseen mark is the session's own.
    if (roster.entry(signal.meta.session_id) !== undefined) {
      sink.turn("turn.ended", {
        sessionId: signal.meta.session_id,
        at: toTime(signal.at.wall),
        mark: false,
      });
    }
  }
  publishHookSide(sink, changes);
  try {
    sink.watchdog?.observe(signal, changes);
  } catch (error) {
    sink.log.error("watchdog_observe_failed", {
      signal: signal.kind,
      name: error instanceof Error ? error.name : "unknown",
    });
  }
  try {
    sink.afterApply?.(signal, changes);
  } catch (error) {
    sink.log.error("after_apply_failed", {
      signal: signal.kind,
      name: error instanceof Error ? error.name : "unknown",
    });
  }
}

/**
 * Sends what changed of `Health`: a change is logged and published, a hook at least
 * `HOOK_HEALTH_EVERY_MS` after the published one is published, and anything else (the time of
 * the last poll or hook) is sent quietly, so a snapshot reads it.
 */
function reportHealth(
  sink: RosterSink,
  changes: readonly Change[],
  origin: { source: string; sourceAt: number } | null,
): void {
  const { roster, log } = sink;
  if (!sink.hookHealth) sink.hookHealth = { publishedAt: null };
  const hookHealth = sink.hookHealth;
  const send = (health: Health, quiet: boolean) => {
    sink.reported = JSON.stringify(health);
    sink.report?.({
      health,
      ...(quiet ? { quiet: true } : {}),
      ...(!quiet && origin
        ? { cause: { source: origin.source, at: toTime(origin.sourceAt) } }
        : {}),
    });
  };
  let hookSeen = false;
  for (const change of changes) {
    if (change.kind === "hookSeen") hookSeen = true;
    if (change.kind !== "health") continue;
    log.info("health_changed", {
      agentsPoll: change.health.agentsPoll,
      swttch: change.health.swttch,
      history: change.health.history,
    });
    // A published health change carries `lastHookAt` too.
    hookHealth.publishedAt = roster.lastHookWall;
    send(change.health, false);
  }
  const last = roster.lastHookWall;
  const published = hookHealth.publishedAt;
  if (
    hookSeen &&
    last !== null &&
    (published === null || last - published >= HOOK_HEALTH_EVERY_MS)
  ) {
    send(roster.health, false);
    hookHealth.publishedAt = last;
  }
  const health = roster.health;
  if (JSON.stringify(health) !== (sink.reported ?? "")) send(health, true);
}

/** The census and the poll request that follow the events. */
function publishHookSide(sink: RosterSink, changes: readonly Change[]): void {
  const { roster, log } = sink;
  let pollSoon = false;
  for (const change of changes) {
    switch (change.kind) {
      case "hookSeen":
        sink.census?.add(change.event, change.fields, roster.lastHookWall ?? Date.now());
        break;
      case "pollSoon":
        pollSoon = true;
        break;
      default:
        break;
    }
  }
  if (pollSoon && sink.onPollSoon) {
    try {
      sink.onPollSoon();
    } catch (error) {
      log.error("poll_soon_failed", { name: error instanceof Error ? error.name : "unknown" });
    }
  }
}
