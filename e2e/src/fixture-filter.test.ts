import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  filterFixtureRows,
  filterHookRecords,
  parseRecordLines,
  writeFixture,
} from "./fixture-filter.ts";
import { parseClaudeVersion } from "./record-fixtures.ts";

const FOREIGN_ID = "ffffffff-0000-4000-8000-000000000000";

describe("fixture filter", () => {
  let dir: string;
  let sandbox: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ah-fixture-"));
    sandbox = join(dir, "sandbox");
    mkdirSync(join(sandbox, "e2e", "proj"), { recursive: true });
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("keeps sandbox rows with the prefix replaced; a row from another folder is written nowhere", () => {
    const foreign = "/Users/someone/Projects/client-x/src";
    const raw = [
      {
        pid: 1,
        cwd: join(sandbox, "e2e", "proj"),
        kind: "interactive",
        startedAt: 1,
        sessionId: "s-sandbox",
        name: `run in ${sandbox}/e2e/proj`,
        status: "idle",
      },
      {
        pid: 2,
        cwd: foreign,
        kind: "interactive",
        startedAt: 1,
        sessionId: FOREIGN_ID,
        name: "client secret",
        status: "busy",
      },
      { pid: 3, cwd: `${sandbox}-other/x`, kind: "interactive", startedAt: 1, sessionId: "s-near" },
      { pid: 4, kind: "interactive", startedAt: 1 },
      "not a row",
    ];
    const rows = filterFixtureRows(raw, sandbox);
    expect(rows).toEqual([
      {
        pid: 1,
        cwd: "$SANDBOX/e2e/proj",
        kind: "interactive",
        startedAt: 1,
        sessionId: "s-sandbox",
        name: "run in $SANDBOX/e2e/proj",
        status: "idle",
      },
    ]);

    const out = join(dir, "out", "claude-9.9.9", "agents-json.json");
    writeFixture(out, rows);
    const written = readdirSync(join(dir, "out"), { recursive: true, encoding: "utf8" });
    expect(written.sort()).toEqual(["claude-9.9.9", join("claude-9.9.9", "agents-json.json")]);
    const text = readFileSync(out, "utf8");
    for (const secret of [foreign, FOREIGN_ID, "client secret", "s-near", sandbox]) {
      expect(text).not.toContain(secret);
    }
  });

  it("gives nothing for a non-array input", () => {
    expect(filterFixtureRows({ cwd: sandbox }, sandbox)).toEqual([]);
  });

  it("reads the version from `claude --version`", () => {
    expect(parseClaudeVersion("2.1.333 (Claude Code)\n")).toBe("2.1.333");
    expect(() => parseClaudeVersion("unknown")).toThrow();
  });

  it("keeps sandbox hook records grouped per session, prefix replaced; others are dropped", () => {
    const proj = join(sandbox, "e2e", "proj");
    const text = [
      JSON.stringify({
        at: 1000,
        payload: {
          hook_event_name: "SessionStart",
          session_id: "s1",
          cwd: proj,
          model: "<redacted>",
        },
      }),
      "not json",
      JSON.stringify({
        at: 1500,
        payload: {
          hook_event_name: "SessionStart",
          session_id: FOREIGN_ID,
          cwd: "/Users/x/client",
        },
      }),
      JSON.stringify({
        at: 1250,
        payload: {
          hook_event_name: "UserPromptSubmit",
          session_id: "s1",
          cwd: proj,
          prompt: "<redacted>",
        },
      }),
      JSON.stringify({ at: 1300, payload: { hook_event_name: "Stop", session_id: "s2" } }),
    ].join("\n");
    const sequences = filterHookRecords(parseRecordLines(text), sandbox);
    expect(sequences).toEqual([
      {
        sessionId: "s1",
        cwd: "$SANDBOX/e2e/proj",
        hooks: [
          {
            offsetMs: 0,
            payload: {
              hook_event_name: "SessionStart",
              session_id: "s1",
              cwd: "$SANDBOX/e2e/proj",
              model: "<redacted>",
            },
          },
          {
            offsetMs: 250,
            payload: {
              hook_event_name: "UserPromptSubmit",
              session_id: "s1",
              cwd: "$SANDBOX/e2e/proj",
              prompt: "<redacted>",
            },
          },
        ],
      },
    ]);
    expect(JSON.stringify(sequences)).not.toContain(FOREIGN_ID);
    expect(JSON.stringify(sequences)).not.toContain(sandbox);
  });
});
