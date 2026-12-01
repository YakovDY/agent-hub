import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Membership } from "../../domain/membership.ts";
import { Roster } from "../../domain/roster.ts";
import { parseAgentsJson } from "./row.ts";

const FIXTURE = new URL("../../../fixtures/claude-2.1.333/agents-json.json", import.meta.url);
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
    const roster = new Roster({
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
});
