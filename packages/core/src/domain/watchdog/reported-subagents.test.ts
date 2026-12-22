/** FB-83: the lifecycle of subagents another watchdog judged. */
import {
  type EventEnvelope,
  ProviderCapabilities,
  type SubagentSummary,
} from "@agent-hub/contract";
import { type EventData, EventSchemas } from "@agent-hub/contract/provider/v2";
import { beforeEach, describe, expect, it } from "vitest";
import { ApiError } from "../../api/errors.ts";
import { EventBus } from "../../events/bus.ts";
import { createLogger } from "../../log.ts";
import { PluginEvents } from "../../providers/plugin-events.ts";
import { routedWatchdog } from "./plugin-subagents.ts";
import { MAX_HELD_PER_SESSION, ReportedSubagents } from "./reported-subagents.ts";
import type { WatchdogApi } from "./watchdog.ts";

const AT = "2026-12-22T10:00:00.000Z";
const E1 = "epi_01J00000000000000000000001";

let events: EventEnvelope[];
let drops: string[];
let calls: Array<[string, unknown]>;
let live: boolean;
/** The project the roster holds the sessions under; null: it was removed. */
let projectId: string | null;
let caps: ProviderCapabilities | null;
let fail: ApiError | null;
let askable: boolean;
let bus: EventBus;
let reported: ReportedSubagents;

const roster = {
  entry: (sessionId: string) =>
    sessionId.startsWith("pc:") && projectId !== null
      ? ({ record: { provider: "pc", live, projectId } } as never)
      : undefined,
  isInRoster: () => true,
  wireIfInRoster: (sessionId: string) => ({ sessionId }) as never,
};

beforeEach(() => {
  events = [];
  drops = [];
  calls = [];
  live = true;
  projectId = "prj_1";
  fail = null;
  askable = true;
  caps = { sessions: true, subagents: { reported: true } };
  bus = new EventBus({ epoch: "ep_test" });
  bus.subscribe((event) => events.push(event));
  reported = new ReportedSubagents({
    bus,
    roster,
    capabilities: () => caps,
    gateway: () => ({
      call: async (_target, op, args) => {
        calls.push([op, args]);
        if (fail) throw fail;
        return (op === "subagent.ask" ? { delivery: "pc", messageId: "m1" } : {}) as never;
      },
    }),
    drop: (provider, ev, code) => drops.push(`${provider}:${ev}:${code}`),
    canAsk: () => askable,
    now: () => Date.parse(AT),
  });
});

type Reported = EventData<"subagent.report">["summaries"][number];

function item(agentId: string, extra: Partial<Reported> = {}): Reported {
  return {
    agentId,
    agentType: "worker",
    shape: "background",
    parentToolUseId: null,
    state: "running",
    activity: { kind: "thinking", since: AT, tool: null },
    inTool: null,
    longRunning: false,
    startedAt: AT,
    endedAt: null,
    endReason: null,
    lastSignAt: AT,
    silentSince: null,
    episode: null,
    ask: { possible: false, reason: "not_silent" },
    ...extra,
  };
}

const flagged = item("a2", {
  state: "flagged_stuck",
  episode: {
    episodeId: E1,
    silentSince: AT,
    askedAt: null,
    askSkipped: null,
    flaggedAt: AT,
    flagReason: "no_output",
    falseAlarm: false,
    endedAt: null,
    outcome: null,
  },
});

const report = (summaries: Reported[], complete = false, sessionId = "pc:s1") =>
  reported.report(
    "pc",
    sessionId,
    EventSchemas["subagent.report"].parse({ sessionId: "s1", summaries, complete }),
  );

const published = () =>
  events.flatMap((e) =>
    e.type === "subagent.updated" ? [(e.data as { subagent: SubagentSummary }).subagent] : [],
  );
const held = () => reported.summaries(0).map((s) => `${s.agentId}:${s.state}`);

describe("reported subagents", () => {
  it("adds to, updates and replaces what a session holds", () => {
    report([item("a1"), flagged]);
    expect(held()).toEqual(["a1:running", "a2:flagged_stuck"]);
    expect(published()[0]).toMatchObject({ sessionId: "pc:s1", projectId: "prj_1" });
    expect(reported.counts("pc:s1")).toEqual({ running: 2, silent: 0, flagged: 1 });
    expect(events.filter((e) => e.type === "session.updated")).toHaveLength(1);

    events.length = 0;
    report([item("a1"), flagged]);
    expect(events).toEqual([]); // the same verdicts again are no news

    report([item("a3")]);
    expect(held()).toEqual(["a1:running", "a2:flagged_stuck", "a3:running"]);

    events.length = 0;
    report([item("a3")], true);
    expect(held()).toEqual(["a3:running"]);
    expect(published().map((s) => [s.agentId, s.state, s.endReason])).toEqual([
      ["a1", "finished", "reconciled"],
      ["a2", "finished", "reconciled"],
    ]);
    expect(reported.counts("pc:s1")).toEqual({ running: 1, silent: 0, flagged: 0 });
  });

  it("goes with its session, its provider and its capability", () => {
    const pluginEvents = new PluginEvents({
      log: createLogger({ dir: null, mirrorToStderr: true, stderr: () => undefined }),
      hasOwnProducer: () => false,
      capabilities: () => caps,
      roster,
      requests: { connect: () => ({}) as never },
      subagents: {
        upsert: () => {
          throw new Error("the signs half is not this source");
        },
        sign: () => undefined,
        sessionLive: () => undefined,
        sessionGone: () => undefined,
        providerGone: () => undefined,
        watchdogGone: () => undefined,
      } as never,
      reported,
      turns: { sessionGone: () => undefined } as never,
    });
    const send = () =>
      pluginEvents.onEvent("pc", "subagent.report", {
        sessionId: "pc:s1",
        summaries: [item("a1")],
        complete: true,
      });
    send();
    pluginEvents.onEvent("pc", "subagent.upsert", { sessionId: "pc:s1", agentId: "x" });
    expect(held()).toEqual(["a1:running"]);

    events.length = 0;
    live = false;
    pluginEvents.sessionsCommitted("pc", [
      { kind: "session", record: { sessionId: "pc:s1", live: false } },
    ]);
    expect(held()).toEqual([]);
    expect(published()).toMatchObject([{ state: "finished", endReason: "session_gone" }]);

    live = true;
    send();
    pluginEvents.providerOff("pc");
    expect(held()).toEqual([]);

    send();
    caps = { sessions: true, subagents: {} };
    pluginEvents.providerUpdated("pc", caps);
    expect(held()).toEqual([]);
    send();
    expect(held()).toEqual([]);
  });

  it("drops a report of an unknown or sleeping session", () => {
    report([item("a1")], false, "other:s1");
    live = false;
    report([item("a1")]);
    expect(held()).toEqual([]);
    expect(drops).toEqual([
      "pc:subagent.report:session_unknown",
      "pc:subagent.report:session_not_live",
    ]);
  });

  it("holds a bounded number", () => {
    report(Array.from({ length: 201 }, (_, i) => item(`r${i}`)));
    expect(held()).toHaveLength(200);
    const done = (i: number) => item(`d${i}`, { state: "finished", endedAt: AT });
    report(Array.from({ length: MAX_HELD_PER_SESSION }, (_, i) => done(i)));
    expect(held()).toHaveLength(MAX_HELD_PER_SESSION);
    expect(held()).toContain(`d${MAX_HELD_PER_SESSION - 1}:finished`);
    expect(held()).not.toContain("d0:finished");
  });

  it("bounds the unfinished ones of a whole plugin", () => {
    for (let s = 0; s < 6; s += 1) {
      report(
        Array.from({ length: 200 }, (_, i) => item(`r${i}`)),
        true,
        `pc:s${s}`,
      );
    }
    expect(held()).toHaveLength(1000);
    expect(drops).toContain("pc:subagent.report:too_many");
    // Room again once some finish, also inside the same report.
    report([item("r0", { state: "finished", endedAt: AT }), item("new")], false, "pc:s0");
    expect(reported.counts("pc:s0").running).toBe(200);
  });

  it("forgets a removed project's sessions, and what they held", async () => {
    for (let s = 0; s < 5; s += 1) {
      report(
        Array.from({ length: 200 }, (_, i) => item(`r${i}`)),
        true,
        `pc:s${s}`,
      );
    }
    projectId = null;
    expect(reported.counts("pc:s1").running).toBe(0);
    expect(await reported.askStatus("pc:s1", "r1")).toMatchObject({ status: 404 });
    // The folder is registered again: a new project, the same session ids.
    projectId = "prj_2";
    events.length = 0;
    reported.republish("pc:s1");
    expect(published()).toEqual([]);
    expect(held()).toEqual([]);
    report([item("a1")]);
    expect(reported.summaries(0)).toMatchObject([{ agentId: "a1", projectId: "prj_2" }]);
    expect(drops).toEqual([]);
  });

  it("asks and marks through the plugin, keeping its refusals", async () => {
    report([flagged]);
    expect(await reported.askStatus("pc:s1", "a2")).toEqual({
      ok: true,
      delivery: "plugin",
      messageId: "m1",
    });
    expect(await reported.markFalseAlarm("pc:s1", "a2", E1, true)).toMatchObject({ ok: true });
    expect(reported.summaries(0)[0]?.episode?.falseAlarm).toBe(true);
    expect(calls.map(([op]) => op)).toEqual(["subagent.ask", "subagent.falseAlarm"]);
    expect(await reported.askStatus("pc:s1", "nobody")).toMatchObject({ status: 404 });
    fail = new ApiError(409, "episode_not_flagged", "Never flagged.");
    expect(await reported.markFalseAlarm("pc:s1", "a2", E1, false)).toMatchObject({
      ok: false,
      status: 409,
      code: "episode_not_flagged",
    });
    expect(reported.summaries(0)[0]?.episode?.falseAlarm).toBe(true);
  });

  it("is routed beside the other watchdogs by the provider's capability", () => {
    const stale = { sessionId: "pc:s1", agentId: "old", startedAt: AT } as SubagentSummary;
    const plugins = { summaries: () => [stale], counts: () => "signs" } as unknown as WatchdogApi;
    const routed = routedWatchdog({
      primary: { summaries: () => [], counts: () => "primary" } as unknown as WatchdogApi,
      plugins,
      reported,
      isPrimary: (sessionId) => sessionId === "claude",
    });
    report([item("a1")]);
    expect(routed.summaries(0).map((s) => s.agentId)).toEqual(["a1"]);
    expect(routed.counts("pc:s1")).toEqual({ running: 1, silent: 0, flagged: 0 });
    expect(routed.counts("claude")).toBe("primary");
    caps = { sessions: true, subagents: {} };
    expect(routed.counts("pc:s1")).toBe("signs");
  });

  it("refuses a manifest with both watchdogs", () => {
    const parse = (subagents: unknown) =>
      ProviderCapabilities.safeParse({ sessions: true, subagents }).success;
    expect(parse({ reported: true })).toBe(true);
    expect(parse({ watchdog: { signs: [] } })).toBe(true);
    expect(parse({ reported: true, watchdog: { signs: [] } })).toBe(false);
  });
});

describe("a provider nothing can be passed on to yet (FB-83)", () => {
  it("offers no status ask, whatever the report says", () => {
    askable = false;
    reported.report("pc", "pc:s1", {
      sessionId: "s1",
      complete: true,
      summaries: [item("a1", { ask: { possible: true, reason: null } })],
    });
    expect(reported.summaries(Date.parse(AT))[0]?.ask).toEqual({
      possible: false,
      reason: "no_message_channel",
    });
  });
});
