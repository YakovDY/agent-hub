import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  filterFixtureRows,
  filterHookRecords,
  parseRecordLines,
  scrubRegistryEntry,
  selectRegistryEntry,
  writeFixture,
} from "./fixture-filter.ts";
import { parseClaudeVersion } from "./record-fixtures.ts";
import { keyPaths, RECORDED_ENTRY_PATH } from "./record-registry-entry.ts";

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

  it("registry entry: only the newest entry inside the checkout; tokens and unknown values scrubbed", () => {
    const repo = join(dir, "repo");
    mkdirSync(join(repo, "sub"), { recursive: true });
    const entry = (
      workingDir: string,
      startedAt: unknown,
      extra: Record<string, unknown> = {},
    ) => ({
      pid: 4711,
      sessionId: "5f0c2a8e-3b1d-4c6e-9a7f-2d4b8e1c0a93",
      workingDir,
      startedAt,
      owner: { pid: 4702, argv1: "/Users/someone/plugin/backend.js" },
      control: { port: 51234, token: "AHSECRETTOKEN" },
      ...extra,
    });
    const foreign = entry("/Users/someone/Projects/client-x", "2026-12-02T10:00:00.000Z");
    const older = entry(repo, "2026-12-01T10:00:00.000Z");
    const newer = entry(join(repo, "sub"), "2026-12-01T11:00:00.000Z", {
      extraKey: "client secret",
      owner: { pid: 4702, argv1: "x", env: { A: "1" } },
    });
    expect(selectRegistryEntry([foreign, "junk", null], repo)).toBeNull();
    const picked = selectRegistryEntry([foreign, older, newer], repo);
    expect(picked).toBe(newer);
    const scrubbed = scrubRegistryEntry(picked as Record<string, unknown>, repo);
    expect(scrubbed).toEqual({
      pid: 4711,
      sessionId: "5f0c2a8e-3b1d-4c6e-9a7f-2d4b8e1c0a93",
      workingDir: "$REPO/sub",
      startedAt: "2026-12-01T11:00:00.000Z",
      owner: { pid: 4702, argv1: "<argv1>", env: "<redacted>" },
      control: { port: 51234, token: "<token>" },
      extraKey: "<redacted>",
    });
    const text = JSON.stringify(scrubbed);
    for (const secret of ["AHSECRETTOKEN", "client secret", "someone", repo]) {
      expect(text).not.toContain(secret);
    }
    expect(scrubRegistryEntry(older, repo).workingDir).toBe("$REPO");
    expect(keyPaths(scrubbed)).toEqual([
      "control.port",
      "control.token",
      "extraKey",
      "owner.argv1",
      "owner.env",
      "owner.pid",
      "pid",
      "sessionId",
      "startedAt",
      "workingDir",
    ]);
  });
  it("registry recorder: no entry inside the checkout → exit 1, prints no foreign value, writes nothing", () => {
    const registry = join(dir, "registry");
    mkdirSync(registry);
    writeFileSync(
      join(registry, "4711.json"),
      JSON.stringify({
        pid: 4711,
        sessionId: FOREIGN_ID,
        workingDir: "/Users/someone/Projects/client-x",
        owner: { pid: 4702, argv1: "x" },
        control: { port: 51234, token: "AHSECRETTOKEN" },
      }),
    );
    const before = existsSync(RECORDED_ENTRY_PATH) ? readFileSync(RECORDED_ENTRY_PATH) : null;
    const script = new URL("./record-registry-entry.ts", import.meta.url).pathname;
    const result = spawnSync(
      process.execPath,
      ["--conditions=development", script, "--registry-dir", registry],
      { encoding: "utf8", timeout: 30_000 },
    );
    expect(result.status).toBe(1);
    const output = `${result.stdout}${result.stderr}`;
    for (const value of [FOREIGN_ID, "client-x", "AHSECRETTOKEN"]) {
      expect(output).not.toContain(value);
    }
    const after = existsSync(RECORDED_ENTRY_PATH) ? readFileSync(RECORDED_ENTRY_PATH) : null;
    expect(after).toEqual(before);
  });
});
