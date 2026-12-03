/**
 * False-alarm marks (E04 AD-68): one `subagent.false_alarm` row in `metric_events` per mark or
 * undo of a flagged episode. `started_at` = `ended_at` = the command time; `origin` = `marked` or
 * `undone`; `detail` = the episode id. The watchdog is the only caller; this is the only writer
 * of the name. Rows hold ids, times and codes only.
 */
import type { Db } from "../../store/db.ts";

export const FALSE_ALARM_EVENT = "subagent.false_alarm";

export type FalseAlarmOrigin = "marked" | "undone";

/** What the watchdog needs of the false-alarm writer. */
export interface FalseAlarmMetricsApi {
  /** Records one mark (`marked` true) or undo; a store error is logged, never thrown. */
  record(mark: {
    sessionId: string;
    projectId: string | null;
    at: number;
    episodeId: string;
    marked: boolean;
  }): void;
}

export class FalseAlarmMetrics implements FalseAlarmMetricsApi {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  record(mark: {
    sessionId: string;
    projectId: string | null;
    at: number;
    episodeId: string;
    marked: boolean;
  }): void {
    const origin: FalseAlarmOrigin = mark.marked ? "marked" : "undone";
    this.db
      .prepare(
        "INSERT INTO metric_events (name, session_id, project_id, started_at, ended_at, origin, detail, censored) VALUES (?, ?, ?, ?, ?, ?, ?, 0)",
      )
      .run(
        FALSE_ALARM_EVENT,
        mark.sessionId,
        mark.projectId,
        mark.at,
        mark.at,
        origin,
        mark.episodeId,
      );
  }
}
