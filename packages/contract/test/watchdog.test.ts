/** E04 story 1 schemas: subagent summary, counts, snapshot field, event type (AD-69). */
import { describe, expect, it } from "vitest";
import {
  AskReason,
  CommandNames,
  ErrorCodes,
  EventTypes,
  Session,
  Snapshot,
  SubagentCounts,
  SubagentEventData,
  SubagentSummary,
  SubagentsAskStatus,
  SubagentsAskStatusAccepted,
  SubagentsMarkFalseAlarm,
  v1Schemas,
  WatchdogLogEntry,
  WatchdogLogPage,
  WatchdogMetrics,
  WeeklyMetrics,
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

describe("E04 status ask contract (story 4.3)", () => {
  it("names the command and the error code, and parses the body and its accepted result", () => {
    expect(CommandNames.subagentsAskStatus).toBe("subagents.askStatus");
    expect(ErrorCodes.askNotPossible).toBe("ask_not_possible");
    expect(
      SubagentsAskStatus.parse({
        commandId: "cmd_01J9ZZZZZZZZZZZZZZZZZZZZZZ",
        sessionId: "s",
        agentId: "a",
      }),
    ).toMatchObject({ sessionId: "s", agentId: "a" });
    expect(
      SubagentsAskStatus.safeParse({
        commandId: "cmd_01J9ZZZZZZZZZZZZZZZZZZZZZZ",
        sessionId: "s",
      }).success,
    ).toBe(false);
    expect(
      SubagentsAskStatusAccepted.parse({
        commandId: "x",
        status: "accepted",
        result: { delivery: "host", messageId: "msg_1" },
      }).result.delivery,
    ).toBe("host");
  });

  it("adds after_restart to AskReason and lists the command schemas in v1Schemas", () => {
    expect(AskReason.parse("after_restart")).toBe("after_restart");
    for (const name of ["SubagentsAskStatus", "SubagentsAskStatusAccepted"]) {
      expect(Object.keys(v1Schemas), name).toContain(name);
    }
  });
});

describe("E04 false alarms, log and weekly block (story 4.4)", () => {
  const entry = {
    id: "wdg_01J9ZZZZZZZZZZZZZZZZZZZZZZ",
    sessionId: "s",
    agentId: "a",
    episodeId: "epi_01J9ZZZZZZZZZZZZZZZZZZZZZZ",
    at: T,
    kind: "false_alarm",
    fromState: null,
    toState: null,
    reason: null,
    detail: { falseAlarm: true },
  };

  it("names the command, the error code and the event, and parses the body", () => {
    expect(CommandNames.subagentsMarkFalseAlarm).toBe("subagents.markFalseAlarm");
    expect(ErrorCodes.episodeNotFlagged).toBe("episode_not_flagged");
    expect(EventTypes.watchdogLogged).toBe("watchdog.logged");
    const body = {
      commandId: "cmd_01J9ZZZZZZZZZZZZZZZZZZZZZZ",
      sessionId: "s",
      agentId: "a",
      episodeId: "epi_01J9ZZZZZZZZZZZZZZZZZZZZZZ",
      falseAlarm: true,
    };
    expect(SubagentsMarkFalseAlarm.parse(body).falseAlarm).toBe(true);
    expect(SubagentsMarkFalseAlarm.safeParse({ ...body, episodeId: "x" }).success).toBe(false);
    expect(SubagentsMarkFalseAlarm.safeParse({ ...body, falseAlarm: "yes" }).success).toBe(false);
  });

  it("parses a log entry and a page, and rejects a bad id or kind", () => {
    expect(WatchdogLogEntry.parse(entry).kind).toBe("false_alarm");
    expect(WatchdogLogPage.parse({ items: [entry], nextBefore: null }).items).toHaveLength(1);
    expect(WatchdogLogEntry.safeParse({ ...entry, id: "x" }).success).toBe(false);
    expect(WatchdogLogEntry.safeParse({ ...entry, kind: "nope" }).success).toBe(false);
  });

  it("adds watchdog to the weekly metrics", () => {
    expect(Object.keys(WeeklyMetrics.shape)).toContain("watchdog");
    expect(
      WatchdogMetrics.parse({
        episodes: 0,
        flags: 0,
        flagLatencyMedianMs: null,
        flagLatencyP90Ms: null,
        falseAlarms: 0,
        workingDays: 0,
        falseAlarmsPerWorkingDay: null,
        asks: { auto: 0, manual: 0 },
      }).asks,
    ).toEqual({ auto: 0, manual: 0 });
    for (const name of ["WatchdogLogEntry", "WatchdogLogPage", "WatchdogMetrics"]) {
      expect(Object.keys(v1Schemas), name).toContain(name);
    }
  });
});
