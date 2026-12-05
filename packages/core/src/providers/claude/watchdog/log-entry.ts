/**
 * The one mapper from a stored `watchdog_events` row to the contract's `WatchdogLogEntry`
 * (AD-67), shared by the log route and the `watchdog.logged` event.
 */
import { toTime, type WatchdogLogEntry } from "@agent-hub/contract";
import type { WatchdogEventRow } from "../../../store/watchdog-events.ts";

export function toLogEntry(row: WatchdogEventRow): WatchdogLogEntry {
  return {
    id: row.id,
    sessionId: row.sessionId,
    agentId: row.agentId,
    episodeId: row.episodeId,
    at: toTime(row.at),
    kind: row.kind,
    fromState: row.fromState,
    toState: row.toState,
    reason: row.reason,
    detail: row.detail ?? {},
  };
}
