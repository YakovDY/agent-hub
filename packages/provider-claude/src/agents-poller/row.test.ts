import { readFileSync } from "node:fs";
import {
  AGENT_ROW_KNOWN_KEYS,
  AGENT_ROW_KNOWN_VALUES,
  AGENT_ROW_REQUIRED_KEYS,
  AgentRow as ContractAgentRow,
} from "@agent-hub/contract";
import { Membership } from "@agent-hub/core/internal/domain/membership";
import { describe, expect, it } from "vitest";
import { claudeRoster } from "../../../core/test/support/claude-roster.ts";
import { AgentRow, parseAgentsJson, rowKeySets } from "./row.ts";

const FIXTURE = new URL("../../../core/fixtures/claude-2.1.333/agents-json.json", import.meta.url);
const SANDBOX = "/tmp/fixture-sandbox";

/** The recorded fixture with `$SANDBOX` replaced by a test root. */
function recorded(): string {
  return readFileSync(FIXTURE, "utf8").replaceAll("$SANDBOX", SANDBOX);
}

describe("AgentRow", () => {
  it("parses every row of the recorded Claude Code 2.1.333 fixture", () => {
    const raw = JSON.parse(recorded()) as unknown[];
    const parsed = parseAgentsJson(recorded());
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.droppedRows).toBe(0);
    expect(parsed.rows).toHaveLength(raw.length);
    expect(parsed.rows.length).toBeGreaterThan(0);
    for (const row of parsed.rows) {
      expect(row.cwd.startsWith(SANDBOX)).toBe(true);
      expect(["busy", "waiting", "idle"]).toContain(row.status);
      expect(typeof row.sessionId).toBe("string");
    }
  });

  it("feeds the reducer: recorded rows become sessions of the registered root", () => {
    const parsed = parseAgentsJson(recorded());
    if (!parsed.ok) throw new Error("fixture does not parse");
    const roster = claudeRoster({
      roots: () => [{ projectId: "prj_R", rootPath: `${SANDBOX}/e2e/record` }],
      isAlive: () => true,
      hookGraceMs: 1000,
      rosterWindowMs: 48 * 3_600_000,
      membership: new Membership({ realpath: (path) => path }),
    });
    const at = { wall: Date.now(), mono: 1 };
    roster.apply({ kind: "poll", rows: parsed.rows, startedAt: at, endedAt: at });
    expect(
      roster
        .rosterSessions(at.wall)
        .map((s) => s.relativeCwd)
        .sort(),
    ).toEqual(["", "sub"]);
  });

  it("keeps unknown keys in memory, drops a row missing a required key, fails non-arrays", () => {
    const parsed = parseAgentsJson(
      JSON.stringify([
        { cwd: "/w", kind: "interactive", startedAt: 1, extra: { a: 1 } },
        { kind: "interactive", startedAt: 1 },
        { cwd: "/w", kind: "interactive", startedAt: "yesterday" },
        { cwd: "/w", kind: "interactive", startedAt: 9e15, sessionId: "s-far-future" },
        { cwd: "/w", kind: "background", startedAt: 2, id: "bg1", state: "done", pid: null },
      ]),
    );
    expect(parsed).toMatchObject({ ok: true, droppedRows: 3 });
    expect(parsed.ok && parsed.rows[0]).toMatchObject({ extra: { a: 1 } });
    expect(parseAgentsJson("{}")).toEqual({ ok: false, reason: "not_array" });
    expect(parseAgentsJson("[")).toEqual({ ok: false, reason: "bad_json" });
  });

  it("collects distinct sorted key sets of every object item, valid or not; names only", () => {
    const parsed = parseAgentsJson(
      JSON.stringify([
        { status: "idle", cwd: "/w/private-path", kind: "interactive", startedAt: 1, name: "t" },
        { kind: "interactive", cwd: "/w/b", startedAt: 2, status: "busy", name: "u" },
        { kind: "interactive", startedAt: 1, foo: "bar" },
        "not an object",
        null,
        [1, 2],
      ]),
    );
    expect(parsed).toMatchObject({ ok: true, droppedRows: 4 });
    if (!parsed.ok) return;
    expect(parsed.keySets).toEqual([
      ["cwd", "kind", "name", "startedAt", "status"],
      ["foo", "kind", "startedAt"],
    ]);
    expect(JSON.stringify(parsed.keySets)).not.toContain("private-path");
  });

  it("bounds the key sets: 32 sets, 64 keys each, names of at most 64 characters", () => {
    const items = Array.from({ length: 40 }, (_, i) => ({ cwd: "/w", [`k${i}`]: 1 }));
    const parsed = parseAgentsJson(JSON.stringify(items));
    if (!parsed.ok) throw new Error("parse failed");
    expect(parsed.keySets).toHaveLength(32);
    const wide = Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`k${i}`, i]));
    const long = "x".repeat(65);
    expect(rowKeySets([{ ...wide, [long]: 1 }])[0]).toHaveLength(64);
    expect(rowKeySets([{ [long]: 1, cwd: "/w" }])).toEqual([["cwd"]]);
  });

  it("the contract owns the schema: the re-export is the contract's AgentRow", () => {
    expect(AgentRow).toBe(ContractAgentRow);
    expect(AGENT_ROW_REQUIRED_KEYS).toEqual(["cwd", "kind", "startedAt"]);
    expect([...AGENT_ROW_KNOWN_KEYS].sort()).toEqual(
      [
        "cwd",
        "id",
        "kind",
        "name",
        "pid",
        "sessionId",
        "startedAt",
        "state",
        "status",
        "waitingFor",
      ].sort(),
    );
    expect(AGENT_ROW_KNOWN_VALUES).toEqual({
      kind: ["interactive", "background"],
      status: ["busy", "waiting", "idle"],
    });
  });
});
