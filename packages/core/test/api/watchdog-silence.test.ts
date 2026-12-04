/**
 * E04 story 2 through the HTTP and event surface: hooks in (injected clock, fake trace files and
 * `ps` rows), the snapshot and `subagent.updated` / `session.updated` out; then a core rebooted on
 * the same store keeps the open tool and resets the clocks (req 7).
 */
import {
  type EventEnvelope,
  ProjectsRegisterAccepted,
  SessionUpdatedData,
  Snapshot,
  SubagentEventData,
} from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WatchdogDomain } from "../../src/providers/claude/watchdog/domain.ts";
import type { HookEventName } from "../../src/providers/claude/hook-ingress/meta.ts";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";
import { type DeviceClient, newCommandId } from "../support/device-client.ts";
import { createSandbox, type Sandbox } from "../support/sandbox.ts";

const S1 = "11111111-1111-4111-8111-111111111111";
const CLI_PID = 4242;

describe("watchdog silence over the API", () => {
  let api: TestApi;
  let sandbox: Sandbox;
  let client: DeviceClient;
  let root: string;
  let events: EventEnvelope[];
  let wall = 0;
  let mono = 0;

  beforeEach(async () => {
    sandbox = createSandbox("api-watchdog-silence");
    wall = Date.now();
    mono = 100_000;
    api = await createTestApi({
      homeDir: sandbox.dir("home"),
      watchdog: { silentMs: 15_000, flagMs: 30_000, longRunningMs: 40_000 },
      watchdogClock: { wall: () => wall, mono: () => mono },
    });
    client = await pairedDevice(api);
    root = sandbox.dir("home/proj-a");
    ProjectsRegisterAccepted.parse(
      (await client.command("projects.register", { commandId: newCommandId(), path: root })).body,
    );
    events = [];
    api.bus.subscribe((event) => events.push(event));
    hook("SessionStart");
  });
  afterEach(async () => {
    await api.close();
    sandbox.remove();
  });

  function hook(event: HookEventName, meta: Record<string, string> = {}, advanceMs = 10) {
    wall += advanceMs;
    mono += advanceMs;
    api.apply({
      kind: "hook",
      event,
      meta: {
        hook_event_name: event,
        session_id: S1,
        cwd: root,
        transcript_path: `${root}/.t/${S1}.jsonl`,
        ...meta,
      },
      fields: [],
      pid: CLI_PID,
      at: { wall, mono },
    });
  }

  async function snapshot(): Promise<Snapshot> {
    const response = await client.http({
      method: "GET",
      url: "/api/v1/snapshot",
      token: client.token ?? "",
    });
    return Snapshot.parse(response.body);
  }

  const tick = (ms: number) => {
    wall += ms;
    mono += ms;
    api.watchdog.tick();
  };

  it("req 1, 2, 6: silent then flagged_stuck then cleared reach the snapshot and the events with the session counts", async () => {
    hook("SubagentStart", { agent_id: "a1", agent_type: "general-purpose" });
    hook("PreToolUse", {
      agent_id: "a1",
      agent_type: "general-purpose",
      tool_name: "Bash",
      tool_use_id: "t1",
    });
    tick(16_000);
    let snap = await snapshot();
    expect(snap.subagents.map((s) => s.state)).toEqual(["silent"]);
    expect(snap.sessions[0]?.subagentCounts).toEqual({ running: 1, silent: 1, flagged: 0 });
    tick(15_000);
    snap = await snapshot();
    const [flagged] = snap.subagents;
    expect(flagged).toMatchObject({
      state: "flagged_stuck",
      inTool: { name: "Bash", cpuActive: false },
      episode: { flagReason: "tool_no_cpu", outcome: null },
    });
    expect(snap.sessions[0]?.subagentCounts).toEqual({ running: 1, silent: 0, flagged: 1 });
    const subagentStates = events
      .filter((e) => e.type === "subagent.updated")
      .map((e) => SubagentEventData.parse(e.data).subagent.state);
    expect(subagentStates).toEqual(expect.arrayContaining(["silent", "flagged_stuck"]));
    const flaggedCounts = events
      .filter((e) => e.type === "session.updated")
      .map((e) => SessionUpdatedData.parse(e.data).session.subagentCounts.flagged);
    expect(flaggedCounts).toContain(1);
    hook("PostToolUse", {
      agent_id: "a1",
      agent_type: "general-purpose",
      tool_name: "Bash",
      tool_use_id: "t1",
    });
    snap = await snapshot();
    expect(snap.subagents[0]).toMatchObject({
      state: "running",
      episode: { outcome: "recovered" },
    });
    expect(snap.sessions[0]?.subagentCounts).toEqual({ running: 1, silent: 0, flagged: 0 });
  });

  it("req 7: a core rebooted on the same store keeps the open tool, restarts the clock and is flagged only after a full flag time", async () => {
    hook("SubagentStart", { agent_id: "a1", agent_type: "general-purpose" });
    hook("PreToolUse", {
      agent_id: "a1",
      agent_type: "general-purpose",
      tool_name: "Bash",
      tool_use_id: "t1",
    });
    tick(20_000);
    expect((await snapshot()).subagents[0]?.state).toBe("silent");
    const rebooted = new WatchdogDomain({
      db: api.db,
      bus: api.bus,
      log: api.log,
      roster: api.roster,
      files: { metaPath: () => null, readMeta: () => null, traceSize: () => null },
      config: {
        enabled: true,
        silentMs: 15_000,
        flagMs: 30_000,
        longRunningMs: 40_000,
        cpuLifeMs: 50,
      },
      silence: api.metrics.silence,
      clock: { wall: () => wall, mono: () => mono },
    });
    rebooted.boot();
    rebooted.reconcile();
    const reset = rebooted.summaries(wall)[0];
    expect(reset).toMatchObject({
      state: "running",
      inTool: { name: "Bash" },
      episode: { outcome: "reset" },
    });
    wall += 29_000;
    mono += 29_000;
    rebooted.tick();
    expect(rebooted.summaries(wall)[0]?.state).toBe("silent");
    wall += 1_000;
    mono += 1_000;
    rebooted.tick();
    expect(rebooted.summaries(wall)[0]?.state).toBe("flagged_stuck");
    rebooted.stop();
  });
});
