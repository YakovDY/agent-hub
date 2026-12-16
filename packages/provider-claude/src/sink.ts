/**
 * Applies one Claude signal to the sessions and commits its changes (`commitChanges`).
 *
 * Hook changes: `hookSeen` feeds the field census; `pollSoon` calls the poller's debounced
 * `requestSoon`; `health.updated` carries a new `lastHookAt` when none was published yet or
 * the published one is at least `HOOK_HEALTH_EVERY_MS` older (the 10-minute no-hook banner
 * needs no finer grain, and a heartbeat per hook would flood the replay buffer).
 *
 * After the events: an admitted prompt feeds the prompt ledger, then the census, the heartbeat
 * and the poll request, then the watchdog and the attention domain observe the signal.
 */
import { EventTypes } from "@agent-hub/contract";
import type { Metrics } from "@agent-hub/core/internal/domain/metrics/index";
import { commitChanges } from "@agent-hub/core/internal/domain/roster-sink";
import type { EventBus } from "@agent-hub/core/internal/events/bus";
import type { Logger } from "@agent-hub/core/internal/log";
import type { Db } from "@agent-hub/core/internal/store/db";
import type { HookCensus } from "./hook-ingress/census.ts";
import type { Change, ClaudeSessions } from "./sessions.ts";
import type { Signal } from "./signals.ts";
import type { WatchdogDomain } from "./watchdog/domain.ts";

/** `health.updated` for `lastHookAt` at most this often. */
export const HOOK_HEALTH_EVERY_MS = 60_000;

export interface RosterSink {
  roster: ClaudeSessions;
  db: Db;
  bus: EventBus;
  log: Logger;
  /** Hook field census (`meta.hook_field_census`); absent in tests that need none. */
  census?: HookCensus;
  /** Brings the next poll forward (the poller's `requestSoon`). */
  onPollSoon?: () => void;
  /** `lastHookAt` (wall ms) last published in a `health.updated`; kept by the sink. */
  hookHealth?: { publishedAt: number | null };
  /** Freshness origins and wait episodes; absent in tests that need none. */
  metrics?: Metrics;
  /** The subagent watchdog (E04): observes every signal after its changes were published. */
  watchdog?: WatchdogDomain;
  /**
   * The attention domain (E03): sees every signal after the roster and the watchdog, so a
   * request never shows `open` on a session the reducer has made asleep.
   */
  afterApply?: (signal: Signal, changes: Change[]) => void;
}

export function applyAndCommit(sink: RosterSink, signal: Signal): Change[] {
  const changes = sink.roster.apply(signal);
  commitApplied(sink, signal, changes);
  return changes;
}

/** Commits changes the roster already produced for `signal` (its own `apply`, or a narrow method). */
export function commitApplied(sink: RosterSink, signal: Signal, changes: Change[]): void {
  const { roster, metrics } = sink;
  commitChanges(sink, signal, changes, () => {
    if (
      metrics &&
      signal.kind === "hook" &&
      signal.promptSha256 !== undefined &&
      // FB-54: a task notification is the agent's own wake-up, not a user prompt (AD-46).
      signal.background?.notification !== true &&
      changes.some((change) => change.kind === "hookSeen")
    ) {
      // AD-46: an admitted prompt is a hub message (matched) or an answer given elsewhere.
      const record = roster.entry(signal.meta.session_id)?.record;
      if (record !== undefined) {
        metrics.answers.prompt(
          signal.meta.session_id,
          record.projectId,
          signal.promptSha256,
          signal.at.wall,
          record.holder,
        );
      }
    }
    if (
      metrics &&
      signal.kind === "hook" &&
      signal.event === "Stop" &&
      changes.some((change) => change.kind === "hookSeen")
    ) {
      // FB-74: a main-agent `Stop` closes one turn.
      const record = roster.entry(signal.meta.session_id)?.record;
      if (record !== undefined) {
        metrics.answers.turnEnd(signal.meta.session_id, record.projectId, signal.at.wall);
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
  });
}

/** The census, the `lastHookAt` heartbeat and the poll request that follow the events. */
function publishHookSide(sink: RosterSink, changes: readonly Change[]): void {
  const { roster, bus, log } = sink;
  if (!sink.hookHealth) sink.hookHealth = { publishedAt: null };
  const hookHealth = sink.hookHealth;
  let hookSeen = false;
  let pollSoon = false;
  for (const change of changes) {
    switch (change.kind) {
      case "health":
        // A published health change carries `lastHookAt` too.
        hookHealth.publishedAt = roster.lastHookWall;
        break;
      case "hookSeen":
        hookSeen = true;
        sink.census?.add(change.event, change.fields, roster.lastHookWall ?? Date.now());
        break;
      case "pollSoon":
        pollSoon = true;
        break;
      default:
        break;
    }
  }
  if (hookSeen) {
    const last = roster.lastHookWall;
    const published = hookHealth.publishedAt;
    if (last !== null && (published === null || last - published >= HOOK_HEALTH_EVERY_MS)) {
      bus.publish(EventTypes.healthUpdated, { health: roster.health });
      hookHealth.publishedAt = last;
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
