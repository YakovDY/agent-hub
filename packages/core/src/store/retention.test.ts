import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLogger } from "../log.ts";
import { type Db, openStore } from "./db.ts";
import { RETENTION, runRetention } from "./retention.ts";

const NOW = Date.parse("2026-12-20T10:00:00.000Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function count(db: Db, table: string): number {
  return (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
}

describe("retention job", () => {
  let dir: string;
  let backupDir: string;
  let logsDir: string;
  let db: Db;
  const log = createLogger({ dir: null, stderr: () => {} });

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "agent-hub-retention-"));
    backupDir = join(dir, "backup");
    logsDir = join(dir, "logs");
    mkdirSync(backupDir);
    mkdirSync(logsDir);
    db = await openStore({ path: join(dir, "hub.db"), backupDir });
  });
  afterEach(() => {
    if (db.isOpen) db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function seedRows(): void {
    db.prepare(
      "INSERT INTO projects (id, root_path, name, color, created_at, updated_at) VALUES ('prj_1', '/p', 'p', '#46A758', 0, 0)",
    ).run();
    const command = db.prepare(
      "INSERT INTO commands (command_id, name, body_hash, http_status, response_json, created_at) VALUES (?, 'x', 'h', 200, '{}', ?)",
    );
    command.run("cmd_old", NOW - 25 * HOUR);
    command.run("cmd_new", NOW - 23 * HOUR);
    const sample = db.prepare("INSERT INTO load_samples (at) VALUES (?)");
    sample.run(NOW - 91 * DAY);
    sample.run(NOW - 89 * DAY);
    const fresh = db.prepare(
      "INSERT INTO freshness_hourly (hour_start, event_type, source) VALUES (?, 'session.updated', 'poll')",
    );
    fresh.run(NOW - 401 * DAY);
    fresh.run(NOW - 399 * DAY);
    const metric = db.prepare(
      "INSERT INTO metric_events (name, started_at) VALUES ('session.wait', ?)",
    );
    metric.run(NOW - 401 * DAY);
    metric.run(NOW - 399 * DAY);
    const session = db.prepare(
      "INSERT INTO sessions (session_id, project_id, cwd, origin, state, state_since, activity_kind, activity_since, live, holder, first_seen_at, last_activity_at, updated_at) VALUES (?, 'prj_1', '/p', 'cli', 'asleep', 0, 'sleeping', 0, ?, 'none', 0, ?, 0)",
    );
    session.run("s_old_asleep", 0, NOW - 91 * DAY);
    session.run("s_old_live", 1, NOW - 91 * DAY);
    session.run("s_recent", 0, NOW - 89 * DAY);
    const attention = db.prepare(
      "INSERT INTO attention_requests (id, session_id, project_id, kind, tool_name, channel, state, opened_at, desk, detail_json, input_json) VALUES (?, 's_old_live', 'prj_1', 'permission', 'Bash', 'host', ?, ?, 0, ?, ?)",
    );
    // Rows go with their session's 90 days, so a week of them is complete or gone (E03 story 6).
    attention.run("att_old", "gone", NOW - 91 * DAY, null, null);
    attention.run("att_mid", "gone", NOW - 89 * DAY, null, null);
    // A resolved row that still holds its text (a write that failed to null it) and an open one.
    attention.run(
      "att_left",
      "answered_in_hub",
      NOW - DAY,
      '{"inputText":"touch x"}',
      '{"input":{}}',
    );
    attention.run(
      "att_open",
      "open",
      NOW - HOUR,
      '{"inputText":"touch y"}',
      '{"input":{"command":"touch y"}}',
    );
    // Subagent rows of not-live sessions go 30 days after their last sign; live sessions keep theirs.
    const subagent = db.prepare(
      "INSERT INTO subagents (session_id, agent_id, project_id, agent_type, shape, state, started_at, last_sign_at) VALUES (?, ?, 'prj_1', 'general-purpose', 'foreground', 'finished', 0, ?)",
    );
    subagent.run("s_recent", "a_old", NOW - 31 * DAY);
    subagent.run("s_recent", "a_new", NOW - 29 * DAY);
    subagent.run("s_old_live", "a_live_old", NOW - 31 * DAY);
    // Watchdog log rows go after 400 days.
    const wd = db.prepare(
      "INSERT INTO watchdog_events (id, session_id, agent_id, at, kind) VALUES (?, 's_recent', 'a1', ?, 'tracked')",
    );
    wd.run("wdg_old", NOW - 401 * DAY);
    wd.run("wdg_new", NOW - 399 * DAY);
    // The frozen `hosts` table is no longer pruned (P4b-3): the rows stay until the cleanup migration.
    const host = db.prepare(
      "INSERT INTO hosts (session_id, host_pid, socket_path, origin, started_at, ended_at, exit_reason) VALUES (?, 1, '/h.sock', 'launch', 0, ?, ?)",
    );
    host.run("s_old_asleep", NOW - 91 * DAY, "idle_stop");
    host.run("s_recent", NOW - 89 * DAY, "stop_command");
    host.run("s_old_live", null, null);
    const hubMessage = db.prepare(
      "INSERT INTO hub_messages (id, session_id, kind, channel, prompt_sha256, sent_at) VALUES (?, 's_recent', 'message', 'host', ?, ?)",
    );
    hubMessage.run("msg_old", "a".repeat(64), NOW - 401 * DAY);
    hubMessage.run("msg_new", "b".repeat(64), NOW - 399 * DAY);
    // FB-62: a deleted upload row goes 7 days after its file; live and recently deleted rows stay.
    const uploadRow = db.prepare(
      "INSERT INTO uploads (id, device_id, safe_name, kind, mime, bytes, created_at, expires_at, deleted_at) VALUES (?, 'd', 'a.png', 'image', 'image/png', 1, 0, 0, ?)",
    );
    uploadRow.run("upl_old", NOW - 8 * DAY);
    uploadRow.run("upl_recent", NOW - 6 * DAY);
    uploadRow.run("upl_live", null);
  }

  it("deletes rows past each limit and keeps the rest", async () => {
    seedRows();
    const result = await runRetention({
      db,
      backupDir,
      logsDir,
      historyDays: 90,
      now: () => NOW,
      log,
    });
    expect(result.failedSteps).toEqual([]);
    expect(result.deleted).toEqual({
      commands: 1,
      load_samples: 1,
      freshness_hourly: 1,
      metric_events: 1,
      attention_requests: 1,
      subagents: 1,
      watchdog_events: 1,
      hub_messages: 1,
      uploads: 1,
      sessions: 1,
    });
    expect(result.attentionDetailsCleared).toBe(1);
    expect(
      db.prepare("SELECT id, detail_json, input_json FROM attention_requests ORDER BY id").all(),
    ).toEqual([
      { id: "att_left", detail_json: null, input_json: null },
      { id: "att_mid", detail_json: null, input_json: null },
      {
        id: "att_open",
        detail_json: '{"inputText":"touch y"}',
        input_json: '{"input":{"command":"touch y"}}',
      },
    ]);
    expect(db.prepare("SELECT id FROM watchdog_events").all()).toEqual([{ id: "wdg_new" }]);
    expect(db.prepare("SELECT session_id FROM hosts ORDER BY session_id").all()).toEqual([
      { session_id: "s_old_live" },
      { session_id: "s_recent" },
    ]);
    expect(db.prepare("SELECT agent_id FROM subagents ORDER BY agent_id").all()).toEqual([
      { agent_id: "a_live_old" },
      { agent_id: "a_new" },
    ]);
    expect(db.prepare("SELECT id FROM hub_messages").all()).toEqual([{ id: "msg_new" }]);
    expect(db.prepare("SELECT id FROM uploads ORDER BY id").all()).toEqual([
      { id: "upl_live" },
      { id: "upl_recent" },
    ]);
    expect(count(db, "commands")).toBe(1);
    expect(count(db, "load_samples")).toBe(1);
    expect(count(db, "freshness_hourly")).toBe(1);
    expect(count(db, "metric_events")).toBe(1);
    const sessions = db.prepare("SELECT session_id FROM sessions ORDER BY session_id").all();
    expect(sessions).toEqual([{ session_id: "s_old_live" }, { session_id: "s_recent" }]);
  });

  it("uses historyDays for not-live sessions", async () => {
    seedRows();
    await runRetention({ db, backupDir, logsDir, historyDays: 30, now: () => NOW, log });
    expect(db.prepare("SELECT session_id FROM sessions").all()).toEqual([
      { session_id: "s_old_live" },
    ]);
  });

  it("writes today's backup once and keeps the 7 newest daily backups, never pre-migration ones", async () => {
    for (let day = 1; day <= 8; day += 1) {
      writeFileSync(join(backupDir, `hub-2026-12-${String(day).padStart(2, "0")}.db`), "old");
    }
    // A partial file left by a run killed mid-backup is replaced, never kept.
    writeFileSync(join(backupDir, "hub-2026-12-20.db.tmp"), "partial");
    const first = await runRetention({
      db,
      backupDir,
      logsDir,
      historyDays: 90,
      now: () => NOW,
      log,
    });
    expect(first.backupWritten).toBe("hub-2026-12-20.db");
    const files = readdirSync(backupDir).sort();
    expect(files).toEqual([
      "hub-2026-12-03.db",
      "hub-2026-12-04.db",
      "hub-2026-12-05.db",
      "hub-2026-12-06.db",
      "hub-2026-12-07.db",
      "hub-2026-12-08.db",
      "hub-2026-12-20.db",
      "hub-pre-0001.db",
      "hub-pre-0002.db",
      "hub-pre-0003.db",
      "hub-pre-0004.db",
      "hub-pre-0005.db",
      "hub-pre-0006.db",
      "hub-pre-0007.db",
      "hub-pre-0008.db",
      "hub-pre-0009.db",
      "hub-pre-0010.db",
      "hub-pre-0011.db",
      "hub-pre-0012.db",
      "hub-pre-0013.db",
      "hub-pre-0014.db",
      "hub-pre-0015.db",
      "hub-pre-0016.db",
      "hub-pre-0017.db",
      "hub-pre-0018.db",
      "hub-pre-0019.db",
      "hub-pre-0020.db",
      "hub-pre-0021.db",
      "hub-pre-0022.db",
      "hub-pre-0023.db",
      "hub-pre-0024.db",
      "hub-pre-0025.db",
    ]);
    expect(statSync(join(backupDir, "hub-2026-12-20.db")).size).toBeGreaterThan(0);

    const again = await runRetention({
      db,
      backupDir,
      logsDir,
      historyDays: 90,
      now: () => NOW + HOUR,
      log,
    });
    expect(again.backupWritten).toBeNull();
  });

  it("deletes logs older than 14 days and truncates launchd logs above 10 MB", async () => {
    for (const date of ["2026-12-05", "2026-12-06", "2026-12-19"]) {
      writeFileSync(join(logsDir, `core-${date}.jsonl`), "{}\n");
    }
    writeFileSync(join(logsDir, "launchd.out.log"), "");
    truncateSync(join(logsDir, "launchd.out.log"), RETENTION.launchdLogMaxBytes + 1);
    writeFileSync(join(logsDir, "launchd.err.log"), "small\n");

    const result = await runRetention({
      db,
      backupDir,
      logsDir,
      historyDays: 90,
      now: () => NOW,
      log,
    });
    expect(result.logsRemoved).toBe(1);
    expect(result.logsTruncated).toBe(1);
    expect(readdirSync(logsDir).sort()).toEqual([
      "core-2026-12-06.jsonl",
      "core-2026-12-19.jsonl",
      "launchd.err.log",
      "launchd.out.log",
    ]);
    expect(statSync(join(logsDir, "launchd.out.log")).size).toBe(0);
    expect(statSync(join(logsDir, "launchd.err.log")).size).toBe(6);
  });

  it("FB-82 X9: truncates the service logs of the other service kinds too", async () => {
    for (const name of ["service.out.log", "service.err.log"]) {
      writeFileSync(join(logsDir, name), "");
    }
    truncateSync(join(logsDir, "service.out.log"), RETENTION.launchdLogMaxBytes + 1);
    writeFileSync(join(logsDir, "service.err.log"), "small\n");
    const result = await runRetention({
      db,
      backupDir,
      logsDir,
      historyDays: 90,
      now: () => NOW,
      log,
    });
    expect(result.logsTruncated).toBe(1);
    expect(statSync(join(logsDir, "service.out.log")).size).toBe(0);
    expect(statSync(join(logsDir, "service.err.log")).size).toBe(6);
  });

  it("logs a failing step and carries on", async () => {
    rmSync(logsDir, { recursive: true });
    const lines: string[] = [];
    const capture = createLogger({ dir: null, stderr: (line) => lines.push(line) });
    const result = await runRetention({
      db,
      backupDir,
      logsDir,
      historyDays: 90,
      now: () => NOW,
      log: capture,
    });
    expect(result.failedSteps).toEqual(["prune_logs"]);
    expect(result.backupWritten).toBe("hub-2026-12-20.db");
    expect(lines.map((line) => JSON.parse(line))).toContainEqual(
      expect.objectContaining({
        event: "retention_step_failed",
        step: "prune_logs",
        code: "ENOENT",
      }),
    );
    expect(existsSync(join(backupDir, "hub-2026-12-20.db"))).toBe(true);
  });
});
