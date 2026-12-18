/**
 * The watchdog domain (E04 story 1, AD-61, AD-62) through the test API: hooks in, snapshot and
 * events out, rows in the store. Every row of the story's I/O matrix has a test; the trace
 * files are a fake so `meta.json` can appear late or never.
 */
import {
  type EventEnvelope,
  ProjectsRegisterAccepted,
  Snapshot,
  SubagentEventData,
  type SubagentSummary,
} from "@agent-hub/contract";
import { loadSubagents, upsertSubagent } from "@agent-hub/core/internal/store/subagents";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestApi, pairedDevice, type TestApi } from "../../../core/test/support/api.ts";
import { type DeviceClient, newCommandId } from "../../../core/test/support/device-client.ts";
import { createSandbox, type Sandbox } from "../../../core/test/support/sandbox.ts";
import type { HookEventName } from "../hook-ingress/meta.ts";
import type { HookSignal } from "../signals.ts";
import type { SubagentFiles, SubagentMeta, SubagentRef } from "../transcript/subagent-files.ts";
import { WatchdogDomain } from "./domain.ts";

const S1 = "11111111-1111-4111-8111-111111111111";
const S2 = "22222222-2222-4222-8222-222222222222";
const T_AGENT = "toolu_agent_1";

class FakeFiles implements SubagentFiles {
  readonly metas = new Map<string, SubagentMeta>();
  reads = 0;
  metaPath(ref: SubagentRef): string | null {
    return `/fake/${ref.sessionId}/agent-${ref.agentId}.meta.json`;
  }
  readMeta(ref: SubagentRef): SubagentMeta | null {
    this.reads += 1;
    return this.metas.get(ref.agentId) ?? null;
  }
  traceSize(): number | null {
    return null;
  }
  set(agentId: string, meta: Partial<SubagentMeta>): void {
    this.metas.set(agentId, {
      toolUseId: null,
      requestShape: null,
      finished: false,
      keys: ["toolUseId", "requestShape"],
      ...meta,
    });
  }
}

describe("watchdog domain", () => {
  let api: TestApi;
  let sandbox: Sandbox;
  let client: DeviceClient;
  let files: FakeFiles;
  let root: string;
  let events: EventEnvelope[];
  let wall: number;
  let mono: number;

  beforeEach(async () => {
    sandbox = createSandbox("watchdog");
    files = new FakeFiles();
    api = await createTestApi({ homeDir: sandbox.dir("home"), subagentFiles: files });
    client = await pairedDevice(api);
    root = sandbox.dir("home/proj-a");
    ProjectsRegisterAccepted.parse(
      (await client.command("projects.register", { commandId: newCommandId(), path: root })).body,
    );
    events = [];
    api.bus.subscribe((event) => events.push(event));
    wall = Date.now();
    mono = 100_000;
    hook("SessionStart");
  });
  afterEach(async () => {
    await api.close();
    sandbox.remove();
  });

  function hook(
    event: HookEventName,
    meta: Record<string, string> = {},
    subagent?: HookSignal["subagent"],
    sessionId = S1,
    advanceMs = 10,
  ) {
    wall += advanceMs;
    mono += advanceMs;
    return api.apply({
      kind: "hook",
      event,
      meta: {
        hook_event_name: event,
        session_id: sessionId,
        cwd: root,
        transcript_path: `${root}/.t/${sessionId}.jsonl`,
        ...meta,
      },
      fields: [],
      pid: process.pid,
      at: { wall, mono },
      ...(subagent ? { subagent } : {}),
    });
  }

  const agentCall = (toolUseId: string, runInBackground: boolean | null, advanceMs = 10) =>
    hook(
      "PreToolUse",
      { tool_name: "Agent", tool_use_id: toolUseId, prompt_id: "p1" },
      { runInBackground },
      S1,
      advanceMs,
    );
  const start = (agentId: string, agentType = "general-purpose", advanceMs = 40) =>
    hook("SubagentStart", { agent_id: agentId, agent_type: agentType }, undefined, S1, advanceMs);
  const asAgent = (event: HookEventName, agentId: string, extra: Record<string, string> = {}) =>
    hook(event, { agent_id: agentId, agent_type: "general-purpose", ...extra });

  const summaries = (): SubagentSummary[] => api.watchdog.summaries(wall);
  const one = (agentId: string): SubagentSummary => {
    const found = summaries().find((s) => s.agentId === agentId);
    if (!found) throw new Error(`no subagent ${agentId}`);
    return found;
  };
  const updates = (): SubagentSummary[] =>
    events
      .filter((e) => e.type === "subagent.updated")
      .map((e) => SubagentEventData.parse(e.data).subagent);
  const session = () => {
    const wire = api.roster.wireSession(S1);
    if (!wire) throw new Error("no session");
    return wire;
  };

  it("req 1: tracks a foreground subagent from SubagentStart with the provisional link, evented at once", () => {
    agentCall(T_AGENT, false);
    const before = events.length;
    start("a1");
    const found = one("a1");
    expect(found).toMatchObject({
      sessionId: S1,
      agentId: "a1",
      agentType: "general-purpose",
      state: "running",
      shape: "foreground",
      parentToolUseId: T_AGENT,
      endedAt: null,
      endReason: null,
      silentSince: null,
      episode: null,
      longRunning: false,
      ask: { possible: false, reason: "parent_in_subagent_call" },
    });
    const sent = events.slice(before);
    // The roster's own session.updated first, then the watchdog's two, the last with the count.
    expect(sent.map((e) => e.type).slice(-2)).toEqual(["subagent.updated", "session.updated"]);
    expect(
      (sent.at(-1)?.data as { session: { subagentCounts: unknown } } | undefined)?.session
        .subagentCounts,
    ).toEqual({ running: 1, silent: 0, flagged: 0 });
    expect(updates().at(-1)).toMatchObject({ agentId: "a1", state: "running" });
    expect(session().subagentCounts).toEqual({ running: 1, silent: 0, flagged: 0 });
  });

  it("req 1: the snapshot route lists the subagent and the session count", async () => {
    agentCall(T_AGENT, false);
    start("a1");
    const response = await client.http({
      method: "GET",
      url: "/api/v1/snapshot",
      token: client.token ?? "",
    });
    expect(response.status).toBe(200);
    const snapshot = Snapshot.parse(response.body);
    expect(snapshot.subagents.map((s) => s.agentId)).toEqual(["a1"]);
    expect(snapshot.sessions.find((s) => s.sessionId === S1)?.subagentCounts.running).toBe(1);
  });

  it("two parallel Agent calls link in order and meta.json corrects a swap", () => {
    agentCall("toolu_p1", false);
    agentCall("toolu_p2", true);
    start("a1");
    start("a2");
    expect(one("a1")).toMatchObject({ parentToolUseId: "toolu_p1", shape: "foreground" });
    expect(one("a2")).toMatchObject({ parentToolUseId: "toolu_p2", shape: "background" });
    files.set("a1", { toolUseId: "toolu_p2", requestShape: "background" });
    files.set("a2", { toolUseId: "toolu_p1", requestShape: "foreground" });
    api.watchdog.tick();
    expect(one("a1")).toMatchObject({ parentToolUseId: "toolu_p2", shape: "background" });
    expect(one("a2")).toMatchObject({ parentToolUseId: "toolu_p1", shape: "foreground" });
  });

  it("a SubagentStart takes only a pending call within 2 s", () => {
    agentCall(T_AGENT, true);
    start("a1", "general-purpose", 2_500);
    expect(one("a1")).toMatchObject({ shape: "unknown", parentToolUseId: null });
  });

  it("a SubagentStart that arrives before its PreToolUse Agent still links to that call", () => {
    start("a1");
    agentCall(T_AGENT, false);
    expect(one("a1")).toMatchObject({ shape: "foreground", parentToolUseId: T_AGENT });
    // The call was consumed: a later subagent does not claim it again.
    start("a2");
    expect(one("a2")).toMatchObject({ shape: "unknown", parentToolUseId: null });
  });

  it("a failed store write is retried on the next observation", () => {
    api.db.exec("ALTER TABLE subagents RENAME TO subagents_away");
    start("a1");
    expect(one("a1").state).toBe("running");
    api.db.exec("ALTER TABLE subagents_away RENAME TO subagents");
    expect(loadSubagents(api.db)).toEqual([]);
    start("a2");
    expect(
      loadSubagents(api.db)
        .map((r) => r.agentId)
        .sort(),
    ).toEqual(["a1", "a2"]);
  });

  it("a repeated SubagentStart of a finished agent reopens its row and claims no call", () => {
    agentCall(T_AGENT, false);
    start("a1");
    const startedAt = one("a1").startedAt;
    hook("SubagentStop", { agent_id: "a1", agent_type: "general-purpose" });
    agentCall("toolu_other", true);
    start("a1");
    expect(summaries()).toHaveLength(1);
    expect(one("a1")).toMatchObject({
      state: "running",
      endedAt: null,
      endReason: null,
      startedAt,
      shape: "foreground",
      parentToolUseId: T_AGENT,
    });
    start("a2");
    expect(one("a2")).toMatchObject({ parentToolUseId: "toolu_other", shape: "background" });
  });

  it("req 2: no PreToolUse Agent gives shape unknown until meta.json, read at the next tick", () => {
    start("a1");
    expect(one("a1")).toMatchObject({ shape: "unknown", parentToolUseId: null });
    api.watchdog.tick();
    expect(one("a1")).toMatchObject({ shape: "unknown", parentToolUseId: null });
    files.set("a1", { toolUseId: T_AGENT, requestShape: "background" });
    const before = events.length;
    api.watchdog.tick();
    expect(one("a1")).toMatchObject({ shape: "background", parentToolUseId: T_AGENT });
    expect(events.slice(before).map((e) => e.type)).toContain("subagent.updated");
  });

  it("req 2: a meta.json already on disk at SubagentStart is read at once", () => {
    files.set("a1", { toolUseId: T_AGENT, requestShape: "foreground" });
    start("a1");
    expect(one("a1")).toMatchObject({ shape: "foreground", parentToolUseId: T_AGENT });
  });

  it("req 2: a background call links provisionally and meta.json confirms it", () => {
    agentCall(T_AGENT, true);
    start("a1");
    expect(one("a1")).toMatchObject({ shape: "background", parentToolUseId: T_AGENT });
    files.set("a1", { toolUseId: T_AGENT, requestShape: "background" });
    api.watchdog.tick();
    expect(one("a1")).toMatchObject({ shape: "background", parentToolUseId: T_AGENT });
  });

  it("req 2: an invalid or missing meta.json keeps the subagent unknown and running", () => {
    start("a1");
    for (let i = 0; i < 3; i += 1) api.watchdog.tick();
    expect(one("a1")).toMatchObject({ shape: "unknown", state: "running" });
    expect(files.reads).toBeGreaterThanOrEqual(3);
  });

  it("req 3: the subagent's tool hooks drive its activity and inTool, not the main session", () => {
    start("a1");
    const main = { ...session() };
    asAgent("PreToolUse", "a1", { tool_name: "Bash", tool_use_id: "toolu_b1", prompt_id: "p1" });
    expect(one("a1")).toMatchObject({
      activity: { kind: "running", tool: "Bash" },
      inTool: { name: "Bash", cpuActive: false },
    });
    expect(session()).toMatchObject({
      state: main.state,
      activity: main.activity,
      waitingFor: main.waitingFor,
    });
    asAgent("PostToolUse", "a1", { tool_name: "Bash", tool_use_id: "toolu_b1" });
    expect(one("a1")).toMatchObject({ inTool: null, activity: { kind: "thinking", tool: null } });
    asAgent("PreToolUse", "a1", { tool_name: "Edit", tool_use_id: "toolu_e1", prompt_id: "p1" });
    expect(one("a1").activity).toMatchObject({ kind: "writing", tool: "Edit" });
    expect(session().state).toBe(main.state);
    expect(session().activity).toEqual(main.activity);
    // The store holds the open tool so a restart keeps it.
    expect(loadSubagents(api.db)[0]).toMatchObject({
      openToolName: "Edit",
      openToolUseId: "toolu_e1",
    });
  });

  it("req 4: SubagentStop finishes it stopped and clears a wait owned by that agent only", () => {
    start("a1");
    start("a2");
    asAgent("PermissionRequest", "a1", { tool_name: "Bash" });
    expect(session().state).toBe("waiting");
    hook("SubagentStop", { agent_id: "a2", agent_type: "general-purpose" });
    expect(session().state).toBe("waiting");
    hook("SubagentStop", { agent_id: "a1", agent_type: "general-purpose" });
    expect(session().state).toBe("working");
    expect(one("a1")).toMatchObject({ state: "finished", endReason: "stopped", inTool: null });
    expect(one("a1").endedAt).not.toBeNull();
    expect(one("a2")).toMatchObject({ state: "finished", endReason: "stopped" });
    expect(session().subagentCounts.running).toBe(0);
  });

  it("req 4: SubagentStop without agent_id never clears the main agent's wait (H17)", () => {
    hook("PermissionRequest", { tool_name: "Bash" });
    expect(session().state).toBe("waiting");
    hook("SubagentStop");
    expect(session().state).toBe("waiting");
  });

  it("req 4: the parent's PostToolUse Agent ends a confirmed foreground subagent (parent_returned)", () => {
    agentCall(T_AGENT, false);
    start("a1");
    files.set("a1", { toolUseId: T_AGENT, requestShape: "foreground" });
    api.watchdog.tick();
    hook("PostToolUse", { tool_name: "Agent", tool_use_id: T_AGENT });
    expect(one("a1")).toMatchObject({ state: "finished", endReason: "parent_returned" });
  });

  it("req 4: meta.json written after the start is confirmed when the parent's call returns", () => {
    agentCall(T_AGENT, false);
    start("a1");
    files.set("a1", { toolUseId: T_AGENT, requestShape: "foreground" });
    hook("PostToolUse", { tool_name: "Agent", tool_use_id: T_AGENT });
    expect(one("a1")).toMatchObject({ state: "finished", endReason: "parent_returned" });
  });

  it("req 4: an interrupted Agent call ends it interrupted", () => {
    agentCall(T_AGENT, false);
    start("a1");
    files.set("a1", { toolUseId: T_AGENT, requestShape: "foreground" });
    api.watchdog.tick();
    hook("PostToolUseFailure", { tool_name: "Agent", tool_use_id: T_AGENT }, { isInterrupt: true });
    expect(one("a1")).toMatchObject({ state: "finished", endReason: "interrupted" });
  });

  it("req 4: a provisional link never ends a subagent", () => {
    agentCall(T_AGENT, false);
    start("a1");
    expect(one("a1")).toMatchObject({ shape: "foreground", parentToolUseId: T_AGENT });
    hook("PostToolUse", { tool_name: "Agent", tool_use_id: T_AGENT });
    expect(one("a1").state).toBe("running");
  });

  it("req 4: a background subagent stays running after the parent's PostToolUse Agent", () => {
    agentCall(T_AGENT, true);
    start("a1");
    files.set("a1", { toolUseId: T_AGENT, requestShape: "background" });
    api.watchdog.tick();
    hook("PostToolUse", { tool_name: "Agent", tool_use_id: T_AGENT });
    expect(one("a1").state).toBe("running");
  });

  it("req 4: a parent Stop listing it keeps it; one omitting it ends it reconciled; none changes nothing", () => {
    agentCall(T_AGENT, true);
    start("a1");
    hook("Stop", { prompt_id: "p1" }, { backgroundTasks: [{ id: "a1", status: "running" }] });
    expect(one("a1").state).toBe("running");
    hook("Stop", { prompt_id: "p2" }, { backgroundTasks: null });
    expect(one("a1").state).toBe("running");
    hook("Stop", { prompt_id: "p3" });
    expect(one("a1").state).toBe("running");
    hook("Stop", { prompt_id: "p4" }, { backgroundTasks: [] });
    expect(one("a1")).toMatchObject({ state: "finished", endReason: "reconciled" });
  });

  it("req 4: a parent Stop never ends a foreground subagent", () => {
    agentCall(T_AGENT, false);
    start("a1");
    hook("Stop", { prompt_id: "p1" }, { backgroundTasks: [] });
    expect(one("a1").state).toBe("running");
  });

  it("req 4: the session going asleep ends its subagents session_gone and stays listed", () => {
    start("a1");
    start("a2");
    hook("SessionEnd", { reason: "other" });
    expect(session().live).toBe(false);
    expect(summaries().map((s) => [s.agentId, s.state, s.endReason])).toEqual([
      ["a1", "finished", "session_gone"],
      ["a2", "finished", "session_gone"],
    ]);
    expect(session().subagentCounts.running).toBe(0);
  });

  it("req 4: a later hook reopens a subagent ended other than by SubagentStop", () => {
    agentCall(T_AGENT, false);
    start("a1");
    files.set("a1", { toolUseId: T_AGENT, requestShape: "foreground" });
    api.watchdog.tick();
    hook("PostToolUse", { tool_name: "Agent", tool_use_id: T_AGENT });
    expect(one("a1").state).toBe("finished");
    asAgent("PreToolUse", "a1", { tool_name: "Bash", tool_use_id: "toolu_b1", prompt_id: "p1" });
    expect(one("a1")).toMatchObject({
      state: "running",
      endedAt: null,
      endReason: null,
      inTool: { name: "Bash" },
    });
    expect(session().subagentCounts.running).toBe(1);
  });

  it("req 4: after SubagentStop a later hook does not reopen; the end reason stays stopped", () => {
    start("a1");
    hook("SubagentStop", { agent_id: "a1", agent_type: "general-purpose" });
    asAgent("PostToolUse", "a1", { tool_use_id: "toolu_late" });
    expect(one("a1")).toMatchObject({ state: "finished", endReason: "stopped" });
  });

  it("req 5: a SubagentStop or tool hook of an agent that never started tracks and stores nothing", () => {
    const before = events.length;
    hook("SubagentStop", { agent_id: "helper", agent_type: "general-purpose" });
    asAgent("PreToolUse", "helper", { tool_name: "Bash", tool_use_id: "toolu_h", prompt_id: "p1" });
    asAgent("PostToolUse", "helper", { tool_use_id: "toolu_h" });
    expect(summaries()).toEqual([]);
    expect(loadSubagents(api.db)).toEqual([]);
    expect(events.slice(before).map((e) => e.type)).not.toContain("subagent.updated");
    expect(session().subagentCounts).toEqual({ running: 0, silent: 0, flagged: 0 });
  });

  it("stores ids, type, shape, states and times only", () => {
    agentCall(T_AGENT, false);
    start("a1", "Explore");
    expect(loadSubagents(api.db)).toEqual([
      expect.objectContaining({
        sessionId: S1,
        agentId: "a1",
        agentType: "Explore",
        shape: "foreground",
        parentToolUseId: T_AGENT,
        state: "running",
        endedAt: null,
      }),
    ]);
    const columns = (
      api.db.prepare("PRAGMA table_info(subagents)").all() as Array<{ name: string }>
    ).map((c) => c.name);
    expect(columns.join(",")).not.toMatch(/prompt|description|input|text|content/);
  });

  describe("req 6: restart", () => {
    function restarted(): WatchdogDomain {
      const second = new WatchdogDomain({
        db: api.db,
        bus: api.bus,
        log: api.log,
        roster: api.roster,
        files,
      });
      second.boot();
      return second;
    }

    it("restores a running and a finished subagent with their open tool", () => {
      agentCall(T_AGENT, false);
      start("a1");
      start("a2");
      asAgent("PreToolUse", "a1", { tool_name: "Bash", tool_use_id: "toolu_b1", prompt_id: "p1" });
      hook("SubagentStop", { agent_id: "a2", agent_type: "general-purpose" });
      const second = restarted();
      second.reconcile();
      const restored = second.summaries(wall);
      expect(restored.map((s) => [s.agentId, s.state])).toEqual([
        ["a1", "running"],
        ["a2", "finished"],
      ]);
      expect(restored[0]).toMatchObject({
        shape: "foreground",
        parentToolUseId: T_AGENT,
        inTool: { name: "Bash" },
        activity: { kind: "running", tool: "Bash" },
      });
      expect(restored[1]).toMatchObject({ endReason: "stopped" });
    });

    it("a restored running subagent that ends sends session.updated with running 0", () => {
      start("a1");
      const second = restarted();
      hook("SessionEnd", { reason: "other" });
      const before = events.length;
      second.reconcile();
      const sent = events.slice(before).filter((e) => e.type === "session.updated");
      expect(sent).toHaveLength(1);
      const data = sent[0]?.data as { session: { subagentCounts: { running: number } } };
      expect(data.session.subagentCounts.running).toBe(0);
    });

    it("a finished subagent has the same summary before and after a restart", () => {
      start("a1");
      asAgent("PreToolUse", "a1", { tool_name: "Bash", tool_use_id: "toolu_b1", prompt_id: "p1" });
      hook("SubagentStop", { agent_id: "a1", agent_type: "general-purpose" });
      const second = restarted();
      expect(second.summaries(wall)).toEqual(summaries());
    });

    it("meta.json finished:true ends it reconciled; an unreadable meta.json keeps it running", () => {
      start("a1");
      start("a2");
      files.set("a1", { toolUseId: T_AGENT, requestShape: "foreground", finished: true });
      const second = restarted();
      second.reconcile();
      const byId = new Map(second.summaries(wall).map((s) => [s.agentId, s]));
      expect(byId.get("a1")).toMatchObject({ state: "finished", endReason: "reconciled" });
      expect(byId.get("a2")).toMatchObject({ state: "running" });
    });

    it("ends the subagents of a session that is no longer live as session_gone", () => {
      hook("SessionStart", { source: "resume" }, undefined, S2);
      hook("UserPromptSubmit", { prompt_id: "p1" }, undefined, S2); // it worked: not a ghost
      hook("SessionEnd", { reason: "other" }, undefined, S2);
      upsertSubagent(api.db, {
        sessionId: S2,
        agentId: "gone1",
        projectId: session().projectId,
        agentType: "general-purpose",
        shape: "background",
        parentToolUseId: null,
        state: "running",
        startedAt: wall,
        endedAt: null,
        endReason: null,
        lastSignAt: wall,
        silentSince: null,
        episodeId: null,
        flaggedAt: null,
        flagReason: null,
        askedAt: null,
        longRunningAt: null,
        openToolUseId: null,
        openToolName: null,
        openToolStartedAt: null,
        transcriptPath: null,
      });
      const second = restarted();
      second.reconcile();
      expect(second.summaries(wall)).toEqual([
        expect.objectContaining({ agentId: "gone1", state: "finished", endReason: "session_gone" }),
      ]);
      expect(loadSubagents(api.db)[0]).toMatchObject({
        state: "finished",
        endReason: "session_gone",
      });
    });

    it("does not backfill a subagent that started while the core was down", () => {
      const second = restarted();
      second.reconcile();
      asAgent("PostToolUse", "unseen", { tool_use_id: "toolu_u" });
      expect(second.summaries(wall)).toEqual([]);
    });
  });

  // FB-59: a client drops a session's subagents on `session.removed`, and the core publishes no
  // subagent event while the session is out of the roster. The session coming back is
  // `session.added`, so the core must send its subagents again right after it.
  describe("FB-59: a session that returns to the roster brings its subagents", () => {
    async function removeSession(): Promise<void> {
      const answer = await client.command("sessions.remove", {
        commandId: newCommandId(),
        sessionId: S1,
      });
      expect(answer.status).toBe(200);
    }
    const afterAdded = (): SubagentSummary[] => {
      const index = events.findIndex((e) => e.type === "session.added");
      return events
        .slice(index + 1)
        .filter((e) => e.type === "subagent.updated")
        .map((e) => SubagentEventData.parse(e.data).subagent);
    };

    it("sends every tracked subagent, finished ones included, after session.added", async () => {
      start("a1");
      start("a2");
      hook("Stop");
      expect(session().state).toBe("idle");
      await removeSession();
      // Ends while the session is out of the roster: no event can reach a client.
      events.length = 0;
      hook("SubagentStop", { agent_id: "a1", agent_type: "general-purpose" });
      expect(updates()).toEqual([]);
      events.length = 0;
      hook("UserPromptSubmit");
      expect(events.some((e) => e.type === "session.added")).toBe(true);
      const sent = afterAdded();
      expect(sent.map((s) => [s.agentId, s.state]).sort()).toEqual([
        ["a1", "finished"],
        ["a2", "running"],
      ]);
    });

    it("sends nothing for a session without subagents", () => {
      hook("Stop");
      events.length = 0;
      hook("UserPromptSubmit");
      expect(updates()).toEqual([]);
    });
  });

  it("publishes no subagent event for a hook that changes nothing visible twice", () => {
    start("a1");
    const count = updates().length;
    api.watchdog.tick();
    api.watchdog.tick();
    expect(updates().length).toBe(count);
  });

  it("collects the meta.json key sets it read, names only", () => {
    files.set("a1", { toolUseId: T_AGENT, requestShape: "foreground", keys: ["toolUseId", "x"] });
    start("a1");
    expect(api.watchdog.metaKeys()).toEqual([["toolUseId", "x"]]);
  });
});
