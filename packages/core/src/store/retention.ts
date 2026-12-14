import { existsSync, readdirSync, renameSync, rmSync, statSync, truncateSync } from "node:fs";
import { join } from "node:path";
import { backup } from "node:sqlite";
import type { Logger } from "../log.ts";
import type { Db } from "./db.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Retention limits (arch-epic Data schema and migrations; spine operational envelope). */
export const RETENTION = {
  commandsMs: 24 * HOUR,
  loadSamplesMs: 90 * DAY,
  freshnessMs: 400 * DAY,
  metricEventsMs: 400 * DAY,
  /** `attention_requests` rows, as long as the default session history they cascade with (E03 story 6). */
  attentionMs: 90 * DAY,
  /** `subagents` rows of not-live sessions (E04 Data schema), by their last sign of life. */
  subagentsMs: 30 * DAY,
  /** `watchdog_events` rows, kept with the metrics (E04 AD-67). */
  watchdogEventsMs: 400 * DAY,
  /** Ended `hosts` rows (E02 Data schema); open rows are never deleted. */
  hostsMs: 90 * DAY,
  /** `hub_messages` rows (SHA-256 only), kept with the metrics (E02 AD-46). */
  hubMessagesMs: 400 * DAY,
  /** `uploads` rows, after the file was deleted (FB-62; the file itself goes after 12 h). */
  uploadsDeletedMs: 7 * DAY,
  dailyBackupsKept: 7,
  logsMs: 14 * DAY,
  launchdLogMaxBytes: 10 * 1024 * 1024,
} as const;

/**
 * How often the core runs the job. Timers pause while the Mac sleeps, so a 24 h interval
 * would slip by days; hourly runs keep the cutoffs current and the backup daily (it is
 * written once per UTC date).
 */
export const RETENTION_INTERVAL_MS = HOUR;

export interface RetentionOptions {
  db: Db;
  backupDir: string;
  logsDir: string;
  historyDays: number;
  now: () => number;
  log: Logger;
}

export interface RetentionResult {
  deleted: Record<string, number>;
  /** Non-open `attention_requests` rows whose `detail_json` was still set (AD-18). */
  attentionDetailsCleared: number;
  backupWritten: string | null;
  backupsRemoved: number;
  logsRemoved: number;
  logsTruncated: number;
  failedSteps: string[];
}

function utcDate(at: number): string {
  return new Date(at).toISOString().slice(0, 10);
}

const DAILY_BACKUP = /^hub-(\d{4}-\d{2}-\d{2})\.db$/;
const CORE_LOG = /^core-(\d{4}-\d{2}-\d{2})\.jsonl$/;

/**
 * The daily job (also run once at start). Each step runs on its own: a failing step is
 * logged by name and code and never stops the others or the core.
 */
export async function runRetention(options: RetentionOptions): Promise<RetentionResult> {
  const { db, log } = options;
  const now = options.now();
  const result: RetentionResult = {
    deleted: {},
    attentionDetailsCleared: 0,
    backupWritten: null,
    backupsRemoved: 0,
    logsRemoved: 0,
    logsTruncated: 0,
    failedSteps: [],
  };

  async function step(name: string, fn: () => void | Promise<void>): Promise<void> {
    try {
      await fn();
    } catch (error) {
      result.failedSteps.push(name);
      const code = (error as NodeJS.ErrnoException).code;
      log.error("retention_step_failed", { step: name, code: code ?? "unknown" });
    }
  }

  await step("delete_rows", () => {
    const deletes: Array<[string, string, number]> = [
      ["commands", "DELETE FROM commands WHERE created_at < ?", now - RETENTION.commandsMs],
      ["load_samples", "DELETE FROM load_samples WHERE at < ?", now - RETENTION.loadSamplesMs],
      [
        "freshness_hourly",
        "DELETE FROM freshness_hourly WHERE hour_start < ?",
        now - RETENTION.freshnessMs,
      ],
      [
        "metric_events",
        "DELETE FROM metric_events WHERE started_at < ?",
        now - RETENTION.metricEventsMs,
      ],
      [
        "attention_requests",
        "DELETE FROM attention_requests WHERE opened_at < ?",
        now - RETENTION.attentionMs,
      ],
      [
        "subagents",
        "DELETE FROM subagents WHERE last_sign_at < ? AND session_id IN (SELECT session_id FROM sessions WHERE live = 0)",
        now - RETENTION.subagentsMs,
      ],
      [
        "watchdog_events",
        "DELETE FROM watchdog_events WHERE at < ?",
        now - RETENTION.watchdogEventsMs,
      ],
      [
        "hosts",
        "DELETE FROM hosts WHERE ended_at IS NOT NULL AND ended_at < ?",
        now - RETENTION.hostsMs,
      ],
      [
        "uploads",
        "DELETE FROM uploads WHERE deleted_at IS NOT NULL AND deleted_at < ?",
        now - RETENTION.uploadsDeletedMs,
      ],
      ["hub_messages", "DELETE FROM hub_messages WHERE sent_at < ?", now - RETENTION.hubMessagesMs],
      [
        "sessions",
        "DELETE FROM sessions WHERE live = 0 AND last_activity_at < ?",
        now - options.historyDays * DAY,
      ],
    ];
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const [table, sql, cutoff] of deletes) {
        result.deleted[table] = Number(db.prepare(sql).run(cutoff).changes);
      }
      db.exec("COMMIT");
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      result.deleted = {};
      throw error;
    }
  });

  // AD-18: a resolved request keeps no display text (the resolve already nulls it; this
  // catches anything a failed or older write left behind).
  await step("attention_detail", () => {
    result.attentionDetailsCleared = Number(
      db
        .prepare(
          "UPDATE attention_requests SET detail_json = NULL, input_json = NULL WHERE state != 'open' AND (detail_json IS NOT NULL OR input_json IS NOT NULL)",
        )
        .run().changes,
    );
  });

  await step("daily_backup", async () => {
    const name = `hub-${utcDate(now)}.db`;
    const path = join(options.backupDir, name);
    if (existsSync(path)) return;
    // Written aside and renamed, so a run killed mid-backup leaves no partial daily file.
    const tmp = `${path}.tmp`;
    rmSync(tmp, { force: true });
    await backup(db, tmp);
    renameSync(tmp, path);
    result.backupWritten = name;
  });

  await step("prune_backups", () => {
    const daily = readdirSync(options.backupDir)
      .filter((name) => DAILY_BACKUP.test(name))
      .sort()
      .reverse();
    for (const name of daily.slice(RETENTION.dailyBackupsKept)) {
      rmSync(join(options.backupDir, name), { force: true });
      result.backupsRemoved += 1;
    }
  });

  await step("prune_logs", () => {
    const cutoff = utcDate(now - RETENTION.logsMs);
    for (const name of readdirSync(options.logsDir)) {
      const date = CORE_LOG.exec(name)?.[1];
      if (date !== undefined && date < cutoff) {
        rmSync(join(options.logsDir, name), { force: true });
        result.logsRemoved += 1;
      }
    }
  });

  await step("truncate_launchd_logs", () => {
    for (const name of ["launchd.out.log", "launchd.err.log"]) {
      const path = join(options.logsDir, name);
      if (existsSync(path) && statSync(path).size > RETENTION.launchdLogMaxBytes) {
        truncateSync(path, 0);
        result.logsTruncated += 1;
      }
    }
  });

  log.info("retention_done", {
    commands: result.deleted.commands,
    loadSamples: result.deleted.load_samples,
    freshnessHourly: result.deleted.freshness_hourly,
    metricEvents: result.deleted.metric_events,
    hosts: result.deleted.hosts,
    hubMessages: result.deleted.hub_messages,
    sessions: result.deleted.sessions,
    attentionRequests: result.deleted.attention_requests,
    attentionDetailsCleared: result.attentionDetailsCleared,
    backupWritten: result.backupWritten !== null,
    backupsRemoved: result.backupsRemoved,
    logsRemoved: result.logsRemoved,
    logsTruncated: result.logsTruncated,
    failedSteps: result.failedSteps.length,
  });
  return result;
}
