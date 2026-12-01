/**
 * Applies one signal to the roster and commits its changes: the session rows are written
 * through in one transaction, then the events go out (so a snapshot is consistent with `seq`).
 * Synchronous: no other signal or command can interleave.
 */
import { EventTypes } from "@agent-hub/contract";
import type { EventBus } from "../events/bus.ts";
import type { Logger } from "../log.ts";
import { inTransaction } from "../store/commands.ts";
import type { Db } from "../store/db.ts";
import { upsertSession } from "../store/sessions.ts";
import type { Change, Roster } from "./roster.ts";
import type { Signal } from "./signals.ts";

export interface RosterSink {
  roster: Roster;
  db: Db;
  bus: EventBus;
  log: Logger;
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
  for (const change of changes) {
    if (change.kind === "health") {
      log.info("health_changed", { agentsPoll: change.health.agentsPoll });
      bus.publish(EventTypes.healthUpdated, { health: change.health });
    } else if (change.event === "added") {
      bus.publish(EventTypes.sessionAdded, { session: change.session });
    } else if (change.event === "updated") {
      bus.publish(EventTypes.sessionUpdated, { session: change.session });
    }
  }
  return changes;
}
