/**
 * FB-50 auto-sweep of asleep sessions: a periodic job that removes a session from the roster
 * once it has been asleep longer than its project's `sleepSweepMs`, exactly like the user's
 * "Прибрати всі сплячі" (the row stays, so it is still in "Історія" and can be continued).
 * The rules live in `Roster.sweepAsleep`; this writes the flags through and announces them.
 */
import { EventTypes } from "@agent-hub/contract";
import type { EventBus } from "../events/bus.ts";
import type { Logger } from "../log.ts";
import type { Db } from "../store/db.ts";
import { upsertSession } from "../store/sessions.ts";
import type { Roster } from "./roster.ts";

/** How often the job looks (the shortest setting is one minute). */
export const SLEEP_SWEEP_INTERVAL_MS = 60_000;

export interface SleepSweepDeps {
  roster: Roster;
  db: Db;
  bus: EventBus;
  log: Logger;
  /** Open attention requests of a session (a session with one is never swept). */
  openRequests: (sessionId: string) => number;
}

/** One pass at wall time `now`; returns how many sessions were removed. */
export function runSleepSweep(deps: SleepSweepDeps, now: number): number {
  const { roster, db, bus, log } = deps;
  const flagged = roster.sweepAsleep(now, deps.openRequests);
  if (flagged.length === 0) return 0;
  try {
    for (const entry of flagged) upsertSession(db, entry.record);
  } catch (error) {
    for (const entry of flagged) {
      roster.restoreRemovedAt(
        entry.record.sessionId,
        entry.previousRemovedAt,
        entry.previousRestoredAt,
      );
    }
    throw error;
  }
  log.info("sessions_swept_asleep", { count: flagged.length });
  for (const { record, visible } of flagged) {
    if (!visible) continue;
    // `aged_out`, not `user`: clients keep an open conversation page of a swept session.
    bus.publish(EventTypes.sessionRemoved, {
      sessionId: record.sessionId,
      projectId: record.projectId,
      reason: "aged_out",
    });
  }
  return flagged.length;
}
