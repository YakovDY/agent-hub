/**
 * Silence episodes (E04 AD-68): one `subagent.silence` row in `metric_events` per episode.
 * `started_at` = silence start; `ended_at` = the flag time when flagged, else the recovery, finish
 * or reset time; `origin` = how it ended (`flagged`, `recovered`, `finished`, `reset`); `detail` =
 * whether an ask went (`asked` / `not_asked`). The watchdog is the only caller; this is the only
 * writer of the name. Rows hold ids, times and codes only.
 */
import type { Db } from "../../store/db.ts";

export const SILENCE_EVENT = "subagent.silence";

export type SilenceOrigin = "flagged" | "recovered" | "finished" | "reset";

/** What the watchdog needs of the episode writer. */
export interface SilenceEpisodesApi {
  /** Opens a row at `startedAt`; the row id, or null when the store write failed. */
  open(sessionId: string, projectId: string, startedAt: number): number | null;
  /** Closes an open row (never reopens a closed one); a null id is a no-op. */
  close(id: number | null, endedAt: number, origin: SilenceOrigin, detail: string): void;
  /** The id of the open row of a session started at `startedAt` (after a restart), else null. */
  findOpen(sessionId: string, startedAt: number, exclude?: ReadonlySet<number>): number | null;
  /** Closes every open row not in `keep` as `reset` (rows no stored episode claims, AD-68). */
  closeOrphans(keep: ReadonlySet<number>, endedAt: number): void;
}

export class SilenceEpisodes implements SilenceEpisodesApi {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  open(sessionId: string, projectId: string, startedAt: number): number | null {
    const result = this.db
      .prepare(
        "INSERT INTO metric_events (name, session_id, project_id, started_at, ended_at, origin, detail, censored) VALUES (?, ?, ?, ?, NULL, NULL, NULL, 0)",
      )
      .run(SILENCE_EVENT, sessionId, projectId, startedAt);
    return Number(result.lastInsertRowid);
  }

  close(id: number | null, endedAt: number, origin: SilenceOrigin, detail: string): void {
    if (id === null) return;
    this.db
      .prepare(
        "UPDATE metric_events SET ended_at = max(started_at, ?), origin = ?, detail = ? WHERE id = ? AND ended_at IS NULL",
      )
      .run(endedAt, origin, detail, id);
  }

  findOpen(sessionId: string, startedAt: number, exclude?: ReadonlySet<number>): number | null {
    const rows = this.db
      .prepare(
        "SELECT id FROM metric_events WHERE name = ? AND session_id = ? AND started_at = ? AND ended_at IS NULL ORDER BY id DESC",
      )
      .all(SILENCE_EVENT, sessionId, startedAt) as Array<{ id: number }>;
    return rows.find((row) => !exclude?.has(row.id))?.id ?? null;
  }

  closeOrphans(keep: ReadonlySet<number>, endedAt: number): void {
    const rows = this.db
      .prepare("SELECT id FROM metric_events WHERE name = ? AND ended_at IS NULL")
      .all(SILENCE_EVENT) as Array<{ id: number }>;
    for (const row of rows)
      if (!keep.has(row.id)) this.close(row.id, endedAt, "reset", "not_asked");
  }
}
