/**
 * Commits the changes of one signal: the session rows are written through in one transaction,
 * then the events go out (so a snapshot is consistent with `seq`). Synchronous: no other
 * signal or command can interleave. Provider-neutral: what a provider does with the signal
 * besides (its ledgers, heartbeats, observers) goes in `after`, which runs once the events
 * are published, still under the signal's origin.
 *
 * Metrics (story 1.10): the session changes feed the wait episodes after the write-through,
 * and the events go out under the signal's origin (freshness).
 */
import { EventTypes } from "@agent-hub/contract";
import type { EventBus } from "../events/bus.ts";
import type { Logger } from "../log.ts";
import { inTransaction } from "../store/commands.ts";
import type { Db } from "../store/db.ts";
import { upsertSession } from "../store/sessions.ts";
import type { MeasuredSignal, Metrics } from "./metrics/index.ts";
import type { Change } from "./roster.ts";

export interface CommitSink {
  db: Db;
  bus: EventBus;
  log: Logger;
  /** Freshness origins and wait episodes; absent in tests that need none. */
  metrics?: Metrics;
}

/** Writes rows → `metrics.observe` → publishes the changes under the origin, then `after`. */
export function commitChanges(
  sink: CommitSink,
  signal: MeasuredSignal,
  changes: readonly { kind: string }[],
  after: () => void = () => {},
): void {
  const { db, bus, log, metrics } = sink;
  const own = changes.filter(
    (change): change is Change =>
      change.kind === "session" || change.kind === "health" || change.kind === "removed",
  );
  const sessions = own.filter((change) => change.kind === "session");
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
  if (!metrics) {
    publish(bus, log, own);
    after();
    return;
  }
  metrics.observe(signal, own);
  bus.withOrigin(metrics.originOf(signal), () => {
    publish(bus, log, own);
    after();
  });
}

/** Publishes the committed changes. */
function publish(bus: EventBus, log: Logger, changes: readonly Change[]): void {
  for (const change of changes) {
    switch (change.kind) {
      case "health":
        log.info("health_changed", {
          agentsPoll: change.health.agentsPoll,
          swttch: change.health.swttch,
          history: change.health.history,
        });
        bus.publish(EventTypes.healthUpdated, { health: change.health });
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
    }
  }
}
