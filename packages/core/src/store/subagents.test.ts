import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Db, openStore } from "./db.ts";
import { insertProject } from "./projects.ts";
import { upsertSession } from "./sessions.ts";
import { loadSubagents, type SubagentRow, upsertSubagent } from "./subagents.ts";

const T = Date.parse("2026-12-02T10:00:00.000Z");

function row(extra: Partial<SubagentRow> = {}): SubagentRow {
  return {
    sessionId: "s1",
    agentId: "a1",
    projectId: "prj_A",
    agentType: "general-purpose",
    shape: "foreground",
    parentToolUseId: "toolu_1",
    state: "running",
    startedAt: T,
    endedAt: null,
    endReason: null,
    lastSignAt: T + 5,
    silentSince: null,
    episodeId: null,
    flaggedAt: null,
    flagReason: null,
    askedAt: null,
    longRunningAt: null,
    openToolUseId: "toolu_b",
    openToolName: "Bash",
    openToolStartedAt: T + 4,
    transcriptPath: "/t/s1.jsonl",
    ...extra,
  };
}

describe("subagents store", () => {
  let dir: string;
  let db: Db;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "ah-subagents-"));
    db = await openStore({ path: join(dir, "hub.db"), backupDir: dir });
    insertProject(db, {
      id: "prj_A",
      root: { kind: "local", path: "/w/a" },
      name: "a",
      color: "#E5484D",
      paletteIndex: 0,
      createdAt: T,
      updatedAt: T,
    });
    upsertSession(db, {
      sessionId: "s1",
      projectId: "prj_A",
      cwd: "/w/a",
      relativeCwd: "",
      title: null,
      origin: "cli",
      kind: "interactive",
      state: "working",
      stateSince: T,
      waitingFor: null,
      activityKind: "thinking",
      activitySince: T,
      currentTool: null,
      live: true,
      pid: 1,
      backgroundId: null,
      provider: "claude",
      backgroundState: null,
      holder: "none",
      endReason: null,
      removedAt: null,
      firstSeenAt: T,
      startedAt: T,
      lastActivityAt: T,
      lastHookAt: null,
      alert: null,
      alertAt: null,
      lastTurnEndAt: null,
      seenTurnEndAt: null,
      prompted: true,
      warning: null,
      updatedAt: T,
    });
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("round-trips a row and replaces it on a second upsert", () => {
    upsertSubagent(db, row());
    expect(loadSubagents(db)).toEqual([row()]);
    const finished = row({
      state: "finished",
      endedAt: T + 9,
      endReason: "stopped",
      openToolName: null,
      openToolUseId: null,
      openToolStartedAt: null,
    });
    upsertSubagent(db, finished);
    expect(loadSubagents(db)).toEqual([finished]);
  });

  it("holds metadata columns only", () => {
    const columns = (
      db.prepare("PRAGMA table_info(subagents)").all() as Array<{ name: string }>
    ).map((c) => c.name);
    expect(columns).toEqual([
      "session_id",
      "agent_id",
      "project_id",
      "agent_type",
      "shape",
      "parent_tool_use_id",
      "state",
      "started_at",
      "ended_at",
      "end_reason",
      "last_sign_at",
      "silent_since",
      "episode_id",
      "flagged_at",
      "flag_reason",
      "asked_at",
      "long_running_at",
      "open_tool_use_id",
      "open_tool_name",
      "open_tool_started_at",
      "transcript_path",
    ]);
  });

  it("deletes with its session and refuses an unknown session", () => {
    upsertSubagent(db, row());
    expect(() => upsertSubagent(db, row({ sessionId: "nope" }))).toThrow();
    db.prepare("DELETE FROM sessions WHERE session_id = 's1'").run();
    expect(loadSubagents(db)).toEqual([]);
  });

  it("has a partial index on unfinished states", () => {
    const index = db
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'subagents_unfinished'",
      )
      .get() as { sql: string };
    expect(index.sql).toContain("WHERE state <> 'finished'");
  });
});
