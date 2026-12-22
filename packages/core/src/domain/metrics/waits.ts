/**
 * Wait episodes (R11, AD-33): every entry into `waiting` (any `waitingFor`) opens one
 * `session.wait` row in `metric_events` (`detail` = `waitingFor`, `origin` = the start source),
 * and leaving `waiting` closes it. The `idle` state after a finished turn is not a wait.
 *
 * Open episodes are kept in memory by `sessionId` (loaded from the store at boot) with the
 * project they belong to, so a project removal can censor them after its row is gone.
 */
import type { Db } from "../../store/db.ts";

export const WAIT_EVENT = "session.wait";

/** What the tracker needs of a session record. */
export interface WaitRecord {
  sessionId: string;
  projectId: string;
  state: string;
  waitingFor: string | null;
}

interface OpenWait {
  id: number;
  projectId: string | null;
  /** Loaded at boot: it was open while the core was down. */
  fromPreviousRun: boolean;
}

export class WaitTracker {
  private readonly db: Db;
  private readonly open = new Map<string, OpenWait>();
  /**
   * False until the first reconcile's waits step ran: until then an episode of the previous
   * run may have ended during the downtime, so any close of one is censored.
   */
  private previousRunSettled = false;

  constructor(db: Db) {
    this.db = db;
  }

  /**
   * Loads the open episodes of a previous run (the reconcile then closes or keeps them). When
   * a session has several open rows, the newest is tracked.
   */
  load(): void {
    const rows = this.db
      .prepare(
        "SELECT id, session_id, project_id FROM metric_events WHERE name = ? AND ended_at IS NULL AND session_id IS NOT NULL ORDER BY id",
      )
      .all(WAIT_EVENT) as Array<{ id: number; session_id: string; project_id: string | null }>;
    for (const row of rows) {
      this.open.set(row.session_id, {
        id: row.id,
        projectId: row.project_id,
        fromPreviousRun: true,
      });
    }
  }

  /** Session ids with an open episode (tests, diagnostics). */
  openSessions(): string[] {
    return [...this.open.keys()];
  }

  /**
   * One changed session record: `waiting` with no open episode opens one at `at` from
   * `source`; not `waiting` with one open closes it at `max(start, at)`, unless `deferClose`
   * (a reconcile's own changes: `closeAtReconcile` decides at its end). A change of
   * `waitingFor` while still waiting keeps the same episode. `cutShort`: the session's machine
   * is out of reach, so its real end is not known and the close is censored.
   */
  observe(
    record: WaitRecord,
    source: string,
    at: number,
    options: { deferClose: boolean; cutShort?: boolean },
  ): void {
    const current = this.open.get(record.sessionId);
    if (record.state === "waiting") {
      if (current) return;
      const result = this.db
        .prepare(
          "INSERT INTO metric_events (name, session_id, project_id, started_at, ended_at, origin, detail, censored) VALUES (?, ?, ?, ?, NULL, ?, ?, 0)",
        )
        .run(WAIT_EVENT, record.sessionId, record.projectId, at, source, record.waitingFor);
      this.open.set(record.sessionId, {
        id: Number(result.lastInsertRowid),
        projectId: record.projectId,
        fromPreviousRun: false,
      });
      return;
    }
    if (!current || options.deferClose) return;
    // A previous run's episode closed before the start reconcile settled it: its real end
    // may lie in the downtime, so it is censored.
    const censored =
      options.cutShort === true || (current.fromPreviousRun && !this.previousRunSettled);
    this.close(record.sessionId, current, at, censored);
  }

  /**
   * The reconcile's waits step: an open episode whose session is still `waiting` stays open;
   * every other one (not waiting, or unknown) closes at `at` with `censored = 1`. The kept
   * ones count as normal episodes from then on.
   */
  closeAtReconcile(isWaiting: (sessionId: string) => boolean, at: number): void {
    for (const [sessionId, wait] of [...this.open]) {
      if (isWaiting(sessionId)) continue;
      this.close(sessionId, wait, at, true);
    }
    this.previousRunSettled = true;
  }

  /** A removed project: its sessions' open episodes close at `at` with `censored = 1`. */
  censorProject(projectId: string, at: number): void {
    for (const [sessionId, wait] of [...this.open]) {
      if (wait.projectId === projectId) this.close(sessionId, wait, at, true);
    }
  }

  /** Closes one episode; memory forgets it only once the row is written. */
  private close(sessionId: string, wait: OpenWait, at: number, censored: boolean): void {
    this.db
      .prepare(
        "UPDATE metric_events SET ended_at = max(started_at, ?), censored = ? WHERE id = ? AND ended_at IS NULL",
      )
      .run(at, censored ? 1 : 0, wait.id);
    this.open.delete(sessionId);
  }
}
