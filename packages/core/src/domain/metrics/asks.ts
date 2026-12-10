/**
 * Status asks (E04 AD-68): one `subagent.ask` row in `metric_events` per ask the hub sent to a
 * silent subagent's parent. `started_at` = `ended_at` = the send time; `origin` = `auto` or
 * `manual`; `detail` = the channel (`host` or `plugin`). The watchdog is the only caller; this
 * is the only writer of the name. Never an `answer.*` row (OKR-1 counts the user's answers only).
 * Rows hold ids, times and codes only; never the text or the reply.
 */
import type { Db } from "../../store/db.ts";

export const ASK_EVENT = "subagent.ask";

export type AskOrigin = "auto" | "manual";

/** What the watchdog needs of the ask writer. */
export interface AskMetricsApi {
  /** Records one sent ask; a store error is logged, never thrown. */
  record(ask: {
    sessionId: string;
    projectId: string | null;
    at: number;
    origin: AskOrigin;
    channel: "host" | "plugin";
  }): void;
  /** Automatic asks sent since the local midnight of `wall` (the daily cap's count). */
  autoSince(wall: number): number;
}

/** Epoch ms of the local midnight that starts `wall`'s day. */
export function localDayStart(wall: number): number {
  return new Date(wall).setHours(0, 0, 0, 0);
}

export class AskMetrics {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  record(ask: {
    sessionId: string;
    projectId: string | null;
    at: number;
    origin: AskOrigin;
    channel: "host" | "plugin";
  }): void {
    this.db
      .prepare(
        "INSERT INTO metric_events (name, session_id, project_id, started_at, ended_at, origin, detail, censored) VALUES (?, ?, ?, ?, ?, ?, ?, 0)",
      )
      .run(ASK_EVENT, ask.sessionId, ask.projectId, ask.at, ask.at, ask.origin, ask.channel);
  }

  autoSince(wall: number): number {
    const row = this.db
      .prepare(
        "SELECT count(*) AS n FROM metric_events WHERE name = ? AND origin = 'auto' AND started_at >= ?",
      )
      .get(ASK_EVENT, localDayStart(wall)) as { n: number };
    return Number(row.n);
  }
}
