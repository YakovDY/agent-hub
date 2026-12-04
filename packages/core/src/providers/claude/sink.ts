/**
 * Applies one signal to the roster and commits its changes: the session rows are written
 * through in one transaction, then the events go out (so a snapshot is consistent with `seq`).
 * Synchronous: no other signal or command can interleave.
 *
 * Hook changes: `hookSeen` feeds the field census; `pollSoon` calls the poller's debounced
 * `requestSoon`; `health.updated` carries a new `lastHookAt` when none was published yet or
 * the published one is at least `HOOK_HEALTH_EVERY_MS` older (the 10-minute no-hook banner
 * needs no finer grain, and a heartbeat per hook would flood the replay buffer).
 *
 * Metrics (story 1.10): the session changes feed the wait episodes after the write-through,
 * and the events go out under the signal's origin (freshness).
 */
import { EventTypes } from "@agent-hub/contract";
import type { HookCensus } from "../adapters/hook-ingress/census.ts";
import type { EventBus } from "../events/bus.ts";
import type { Logger } from "../log.ts";
import { inTransaction } from "../store/commands.ts";
import type { Db } from "../store/db.ts";
import { upsertSession } from "../store/sessions.ts";
import type { Metrics } from "./metrics/index.ts";
import type { Change, Roster } from "./roster.ts";
import type { Signal } from "./signals.ts";
import type { WatchdogDomain } from "./watchdog/domain.ts";

/** `health.updated` for `lastHookAt` at most this often. */
export const HOOK_HEALTH_EVERY_MS = 60_000;

export interface RosterSink {
  roster: Roster;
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
  const { roster, db, bus, log } = sink;
  const changes = roster.apply(signal);
  const sessions = changes.filter((change) => change.kind === "session");
  try {
    if (sessions.length > 0) {
      inTransaction(db, () => {
        for (const change of sessions) upsertSession(db, change.record);
      });
    }
  } catch (error) {
    // Memory (and so the snapshot) already holds the change: clients still get the events.
    log.error("roster_write_failed", {
      signal: signal.kind,
      code: String((error as { code?: unknown }).code ?? "unknown"),
    });
  }
  const { metrics } = sink;
  if (!metrics) return publishAndObserve(sink, signal, changes);
  metrics.observe(signal, changes);
  if (
    signal.kind === "hook" &&
    signal.promptSha256 !== undefined &&
    changes.some((change) => change.kind === "hookSeen") &&
    roster.entry(signal.meta.session_id) !== undefined
  ) {
    // AD-46: an admitted prompt is a hub message (matched) or an answer given elsewhere.
    const record = roster.entry(signal.meta.session_id)?.record;
    metrics.answers.prompt(
      signal.meta.session_id,
      record?.projectId ?? null,
      signal.promptSha256,
      signal.at.wall,
      record?.holder,
    );
  }
  return bus.withOrigin(metrics.originOf(signal), () => publishAndObserve(sink, signal, changes));
}

/**
 * Publishes the changes, then lets the watchdog observe the signal: it publishes its own
 * `session.updated` for new subagent counts, which must follow the roster's events.
 */
function publishAndObserve(sink: RosterSink, signal: Signal, changes: Change[]): Change[] {
  publishChanges(sink, changes);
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
  return changes;
}

/** Publishes the committed changes, then the `lastHookAt` heartbeat and the poll request. */
function publishChanges(sink: RosterSink, changes: Change[]): Change[] {
  const { roster, bus, log } = sink;
  if (!sink.hookHealth) sink.hookHealth = { publishedAt: null };
  const hookHealth = sink.hookHealth;
  let hookSeen = false;
  let pollSoon = false;
  for (const change of changes) {
    switch (change.kind) {
      case "health":
        log.info("health_changed", {
          agentsPoll: change.health.agentsPoll,
          swttch: change.health.swttch,
          history: change.health.history,
        });
        bus.publish(EventTypes.healthUpdated, { health: change.health });
        hookHealth.publishedAt = roster.lastHookWall;
        break;
      case "session":
        if (change.event === "added") {
          bus.publish(EventTypes.sessionAdded, { session: change.session });
        } else if (change.event === "updated") {
          bus.publish(EventTypes.sessionUpdated, { session: change.session });
        }
        break;
      case "removed":
        bus.publish(EventTypes.sessionRemoved, {
          sessionId: change.sessionId,
          projectId: change.projectId,
          reason: change.reason,
        });
        break;
      case "hookSeen":
        hookSeen = true;
        sink.census?.add(change.event, change.fields, roster.lastHookWall ?? Date.now());
        break;
      case "pollSoon":
        pollSoon = true;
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
  return changes;
}
