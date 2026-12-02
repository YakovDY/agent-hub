/** E04 story 1 schemas: subagent summary, counts, snapshot field, event type (AD-69). */
import { describe, expect, it } from "vitest";
import {
  EventTypes,
  Session,
  Snapshot,
  SubagentCounts,
  SubagentEventData,
  SubagentSummary,
  v1Schemas,
} from "../src/index.ts";

const T = "2026-12-02T10:00:00.000Z";

const summary = {
  sessionId: "s1",
  agentId: "a1",
  projectId: "prj_1",
  agentType: "general-purpose",
  shape: "foreground",
  parentToolUseId: "toolu_1",
  state: "running",
  activity: { kind: "running", since: T, tool: "Bash" },
  inTool: { name: "Bash", since: T, cpuActive: false },
  longRunning: false,
  startedAt: T,
  endedAt: null,
  endReason: null,
  lastSignAt: T,
  silentSince: null,
  episode: null,
  ask: { possible: false, reason: "not_silent" },
};

describe("E04 watchdog contract (story 4.1)", () => {
  it("parses a running and a finished summary", () => {
    expect(SubagentSummary.parse(summary).state).toBe("running");
    const finished = {
      ...summary,
      state: "finished",
      inTool: null,
      endedAt: T,
      endReason: "parent_returned",
    };
    expect(SubagentSummary.parse(finished).endReason).toBe("parent_returned");
  });

  it("rejects unknown shapes, negative counts and a missing field", () => {
    expect(SubagentSummary.safeParse({ ...summary, shape: "sideways" }).success).toBe(false);
    expect(SubagentSummary.safeParse({ ...summary, state: "paused" }).success).toBe(false);
    const { ask: _ask, ...withoutAsk } = summary;
    expect(SubagentSummary.safeParse(withoutAsk).success).toBe(false);
    expect(SubagentCounts.safeParse({ running: -1, silent: 0, flagged: 0 }).success).toBe(false);
    expect(SubagentCounts.parse({ running: 2, silent: 0, flagged: 0 }).running).toBe(2);
  });

  it("adds subagents to the snapshot and subagentCounts to the session", () => {
    expect(Object.keys(Snapshot.shape)).toContain("subagents");
    expect(Object.keys(Session.shape)).toContain("subagentCounts");
  });

  it("adds the subagent.updated event with a summary", () => {
    expect(EventTypes.subagentUpdated).toBe("subagent.updated");
    expect(SubagentEventData.parse({ subagent: summary }).subagent.agentId).toBe("a1");
  });

  it("lists the new schemas in v1Schemas", () => {
    for (const name of ["SubagentSummary", "SubagentCounts", "SubagentState", "SubagentShape"]) {
      expect(Object.keys(v1Schemas), name).toContain(name);
    }
  });
});
