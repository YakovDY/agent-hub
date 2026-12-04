/**
 * E04 story 2 (AD-63 to AD-65, AD-67, AD-68) through the test API: hooks in, injected clock,
 * fake trace files and fake `ps` rows. One test per requirement and per row of the story's I/O
 * matrix; the requirement number is in the test name.
 */
import {
  type EventEnvelope,
  SubagentEventData,
  type SubagentSummary,
  toTime,
} from "@agent-hub/contract";
import type { PermissionRequestFrame } from "@agent-hub/contract/host";
import { afterEach, describe, expect, it } from "vitest";
import { createTestApi, pairedDevice, type TestApi } from "../../../test/support/api.ts";
import { newCommandId } from "../../../test/support/device-client.ts";
import { createSandbox, type Sandbox } from "../../../test/support/sandbox.ts";
import type {
  SubagentFiles,
  SubagentMeta,
  SubagentRef,
} from "../../adapters/transcript/subagent-files.ts";
import type { HookEventName } from "../../providers/claude/hook-ingress/meta.ts";
import { ProcessProbe, type PsRow } from "../../providers/claude/process-probe.ts";
import type { HookSignal } from "../../providers/claude/signals.ts";
import { loadSessionEvents } from "../../store/watchdog-events.ts";
import { attribute } from "./cpu.ts";
import { DEFAULT_WATCHDOG_CONFIG, type WatchdogConfig, WatchdogDomain } from "./domain.ts";

const S1 = "11111111-1111-4111-8111-111111111111";
const CLI_PID = 4242;

/** The scaled config of the story's scenarios (and of the e2e). */
const SCALED: Partial<WatchdogConfig> = {
  silentMs: 15_000,
  flagMs: 30_000,
  longRunningMs: 40_000,
  cpuLifeMs: 50,
};

class FakeFiles implements SubagentFiles {
  readonly sizes = new Map<string, number>();
  statCalls = 0;
  metaPath(ref: SubagentRef): string | null {
    return `/fake/${ref.sessionId}/agent-${ref.agentId}.meta.json`;
  }
  readMeta(): SubagentMeta | null {
    return null;
  }
  traceSize(ref: SubagentRef): number | null {
    this.statCalls += 1;
    return this.sizes.get(ref.agentId) ?? null;
  }
}

interface Proc {
  pid: number;
  ppid: number;
  cpu: number;
  /** Wall ms the process started. */
  startedAt: number;
  /** CPU ms gained per step. */
  grow: number;
}

describe("watchdog silence", () => {
  let api: TestApi;
  let sandbox: Sandbox;
  let files: FakeFiles;
  let root: string;
  let events: EventEnvelope[];
  let wall = 0;
  let mono = 0;
  let procs: Map<number, Proc>;
  let cliCpu = 0;

  afterEach(async () => {
    await api?.close();
    api = undefined as never;
    sandbox?.remove();
  });

  async function boot(config: Partial<WatchdogConfig> | null = SCALED): Promise<void> {
    sandbox = createSandbox("silence");
    files = new FakeFiles();
    wall = Date.now();
    mono = 100_000;
    procs = new Map();
    cliCpu = 0;
    api = await createTestApi({
      homeDir: sandbox.dir("home"),
      subagentFiles: files,
      ...(config ? { watchdog: config } : {}),
      watchdogClock: { wall: () => wall, mono: () => mono },
    });
    const client = await pairedDevice(api);
    root = sandbox.dir("home/proj-a");
    await client.command("projects.register", { commandId: newCommandId(), path: root });
    events = [];
    api.bus.subscribe((event) => events.push(event));
    hook("SessionStart");
  }

  function hook(
    event: HookEventName,
    meta: Record<string, string> = {},
    subagent?: HookSignal["subagent"],
    advanceMs = 10,
  ) {
    wall += advanceMs;
    mono += advanceMs;
    return api.apply({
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
      ...(subagent ? { subagent } : {}),
    });
  }

  const start = (agentId: string, advanceMs = 10) =>
    hook(
      "SubagentStart",
      { agent_id: agentId, agent_type: "general-purpose" },
      undefined,
      advanceMs,
    );
  const asAgent = (
    event: HookEventName,
    agentId: string,
    extra: Record<string, string> = {},
    advanceMs = 10,
  ) =>
    hook(
      event,
      { agent_id: agentId, agent_type: "general-purpose", ...extra },
      undefined,
      advanceMs,
    );
  const toolOf = (agentId: string, toolUseId: string, tool = "Bash", advanceMs = 10) =>
    asAgent("PreToolUse", agentId, { tool_name: tool, tool_use_id: toolUseId }, advanceMs);
  const toolDone = (agentId: string, toolUseId: string, tool = "Bash", advanceMs = 10) =>
    asAgent("PostToolUse", agentId, { tool_name: tool, tool_use_id: toolUseId }, advanceMs);
  const mainTool = (toolUseId: string, tool = "Bash", advanceMs = 10) =>
    hook("PreToolUse", { tool_name: tool, tool_use_id: toolUseId }, undefined, advanceMs);
  const mainDone = (toolUseId: string, tool = "Bash", advanceMs = 10) =>
    hook("PostToolUse", { tool_name: tool, tool_use_id: toolUseId }, undefined, advanceMs);

  const advance = (ms: number) => {
    wall += ms;
    mono += ms;
  };
  /** Time passes, then one watchdog tick. */
  const tick = (ms: number) => {
    advance(ms);
    api.watchdog.tick();
  };

  const addProc = (pid: number, startedAt: number, grow: number, ppid = CLI_PID) =>
    procs.set(pid, { pid, ppid, cpu: 0, startedAt, grow });
  /** One `ps` sample at the current wall time; every process gains its `grow`. */
  function sample(cliGrow = 0): void {
    cliCpu += cliGrow;
    const rows: PsRow[] = [{ pid: CLI_PID, ppid: 1, cpuMs: cliCpu, elapsedMs: 3_600_000 }];
    for (const proc of procs.values()) {
      proc.cpu += proc.grow;
      rows.push({
        pid: proc.pid,
        ppid: proc.ppid,
        cpuMs: proc.cpu,
        elapsedMs: Math.max(0, Math.floor((wall - proc.startedAt) / 1000) * 1000),
      });
    }
    api.watchdog.cpuSample(rows, wall);
  }
  /** A probe interval: time passes, a `ps` sample lands, the watchdog ticks. */
  const step = (ms: number, cliGrow = 0) => {
    advance(ms);
    sample(cliGrow);
    api.watchdog.tick();
  };

  const summaries = (): SubagentSummary[] => api.watchdog.summaries(wall);
  const one = (agentId: string): SubagentSummary => {
    const found = summaries().find((s) => s.agentId === agentId);
    if (!found) throw new Error(`no subagent ${agentId}`);
    return found;
  };
  const stateLog = (agentId: string): string[] =>
    events
      .filter((e) => e.type === "subagent.updated")
      .map((e) => SubagentEventData.parse(e.data).subagent)
      .filter((s) => s.agentId === agentId)
      .map((s) => s.state);
  const counts = () => api.roster.wireSession(S1)?.subagentCounts;
  const logRows = () => loadSessionEvents(api.db, S1);
  const kinds = (agentId?: string) =>
    logRows()
      .filter((row) => agentId === undefined || row.agentId === agentId)
      .map((row) => row.kind);
  const silenceMetrics = () =>
    api.db
      .prepare(
        "SELECT session_id, started_at, ended_at, origin, detail FROM metric_events WHERE name = 'subagent.silence' ORDER BY id",
      )
      .all() as Array<{
      session_id: string;
      started_at: number;
      ended_at: number | null;
      origin: string | null;
      detail: string | null;
    }>;

  // ---- req 1, 2 -------------------------------------------------------------------------------

  it("req 1: silent at watchdogSilentMs, silentSince = the last sign, silence_start and an open metric row", async () => {
    await boot();
    start("a1");
    toolOf("a1", "t1");
    const lastSign = wall;
    tick(10_000);
    tick(4_000);
    expect(one("a1").state).toBe("running");
    expect(one("a1").silentSince).toBeNull();
    tick(1_000); // 15 s
    const silent = one("a1");
    expect(silent.state).toBe("silent");
    expect(silent.silentSince).toBe(toTime(lastSign));
    expect(silent.lastSignAt).toBe(toTime(lastSign));
    expect(silent.episode).toMatchObject({
      silentSince: toTime(lastSign),
      flaggedAt: null,
      outcome: null,
      falseAlarm: false,
    });
    expect(silent.episode?.episodeId).toMatch(/^epi_[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(silent.ask).toEqual({ possible: false, reason: "parent_in_subagent_call" });
    expect(counts()).toMatchObject({ running: 1, silent: 1, flagged: 0 });
    const row = logRows().find((r) => r.kind === "silence_start");
    expect(row).toMatchObject({
      agentId: "a1",
      episodeId: silent.episode?.episodeId,
      fromState: "running",
      toState: "silent",
      detail: { silentSince: lastSign },
    });
    expect(silenceMetrics()).toEqual([
      { session_id: S1, started_at: lastSign, ended_at: null, origin: null, detail: null },
    ]);
  });

  it("req 2: flagged_stuck <= 40 s after the last sign with tool_no_cpu and the tool name, flagged row and metric closed", async () => {
    await boot();
    start("a1");
    toolOf("a1", "t1");
    const lastSign = wall;
    for (let i = 0; i < 4; i += 1) {
      tick(10_000);
      if (one("a1").state === "flagged_stuck") break;
    }
    const flagged = one("a1");
    expect(flagged.state).toBe("flagged_stuck");
    expect(wall - lastSign).toBeLessThanOrEqual(40_000);
    expect(flagged.episode).toMatchObject({ flagReason: "tool_no_cpu", flaggedAt: toTime(wall) });
    expect(flagged.inTool?.name).toBe("Bash");
    expect(flagged.silentSince).toBe(toTime(lastSign));
    expect(counts()).toMatchObject({ running: 1, silent: 0, flagged: 1 });
    expect(events.some((e) => e.type === "session.updated")).toBe(true);
    expect(logRows().find((r) => r.kind === "flagged")).toMatchObject({
      fromState: "silent",
      toState: "flagged_stuck",
      reason: "tool_no_cpu",
      detail: { tool: "Bash" },
    });
    expect(silenceMetrics()).toEqual([
      {
        session_id: S1,
        started_at: lastSign,
        ended_at: wall,
        origin: "flagged",
        detail: "not_asked",
      },
    ]);
  });

  it("req 2: both thresholds passed in one tick goes silent and flagged at once; no open tool is no_output", async () => {
    await boot();
    start("a1");
    toolOf("a1", "t1");
    toolDone("a1", "t1");
    tick(31_000);
    expect(one("a1").state).toBe("flagged_stuck");
    expect(one("a1").episode?.flagReason).toBe("no_output");
    expect(kinds("a1")).toEqual(["tracked", "silence_start", "flagged"]);
    expect(stateLog("a1")).not.toContain("silent");
  });

  it("req 2: with the default config the flag comes <= 550 s after silence starts (10 s tick)", async () => {
    await boot(null);
    start("a1");
    toolOf("a1", "t1");
    const lastSign = wall;
    let silentAt = 0;
    let flaggedAt = 0;
    for (let i = 0; i < 70; i += 1) {
      tick(10_000);
      const state = one("a1").state;
      if (state === "silent" && silentAt === 0) silentAt = wall - lastSign;
      if (state === "flagged_stuck") {
        flaggedAt = wall - lastSign;
        break;
      }
    }
    expect(silentAt).toBeGreaterThanOrEqual(360_000);
    expect(silentAt).toBeLessThan(370_000);
    expect(flaggedAt).toBeGreaterThanOrEqual(540_000);
    expect(flaggedAt).toBeLessThanOrEqual(550_000);
  });

  // ---- req 3 ----------------------------------------------------------------------------------

  it("req 3: a CPU-busy tool is never silent, cpuActive is true, longRunning at 40 s with one row, no flag", async () => {
    await boot();
    start("a1");
    toolOf("a1", "t1");
    addProc(7001, wall + 100, 1_000);
    for (let i = 0; i < 6; i += 1) {
      step(10_000);
      expect(one("a1").state).toBe("running");
      expect(one("a1").inTool?.cpuActive).toBe(true);
      if (i < 3) expect(one("a1").longRunning).toBe(false);
      if (i >= 3) expect(one("a1").longRunning).toBe(true);
    }
    expect(stateLog("a1").every((state) => state === "running")).toBe(true);
    expect(kinds("a1").filter((kind) => kind === "long_running")).toHaveLength(1);
    expect(kinds("a1")).not.toContain("silence_start");
    expect(logRows().find((r) => r.kind === "long_running")?.detail).toEqual({ tool: "Bash" });
    // The tool closes: longRunning clears (the column is null again), the state never moved.
    toolDone("a1", "t1");
    expect(one("a1").longRunning).toBe(false);
    expect(one("a1").inTool).toBeNull();
  });

  it("req 3: longRunning without CPU never changes the state (informational) and logs once per tool call", async () => {
    await boot({ ...SCALED, silentMs: 600_000, flagMs: 700_000, longRunningMs: 40_000 });
    start("a1");
    toolOf("a1", "t1");
    tick(45_000);
    tick(10_000);
    expect(one("a1").longRunning).toBe(true);
    expect(one("a1").state).toBe("running");
    expect(kinds("a1").filter((kind) => kind === "long_running")).toHaveLength(1);
    toolDone("a1", "t1");
    toolOf("a1", "t2");
    tick(45_000);
    expect(kinds("a1").filter((kind) => kind === "long_running")).toHaveLength(2);
  });

  // ---- req 4 ----------------------------------------------------------------------------------

  it("req 4: only processes attributed by start time to the subagent's own open tool count; a background subagent that hangs while the parent works is flagged", async () => {
    await boot();
    // The parent's Agent call, then two background subagents (a1 hangs, b1 works).
    mainTool("tm_agent", "Agent");
    start("a1");
    start("b1");
    // An MCP server and a dev server started long before any tool of a1.
    addProc(6000, wall - 600_000, 500);
    // a1's first tool ends; its process (a dev server) is left running and growing.
    toolOf("a1", "ta0", "Bash", 100);
    addProc(7000, wall + 100, 500);
    advance(2_000);
    toolDone("a1", "ta0");
    // a1's own tool: its process stays flat.
    advance(2_000);
    toolOf("a1", "ta1");
    const lastSign = wall;
    addProc(7001, wall + 100, 0);
    // The parent's own Bash tool and its growing process.
    advance(4_000);
    mainTool("tm_bash");
    addProc(7002, wall + 100, 500);
    // The sibling's tool and its growing process.
    advance(4_000);
    toolOf("b1", "tb1");
    addProc(7003, wall + 100, 500);
    let a1Flagged = false;
    for (let i = 0; i < 12; i += 1) {
      // The parent keeps working: its hooks are not signs of life for a1.
      mainDone("tm_bash");
      mainTool(`tm_bash_${i}`);
      step(4_000, 500); // the CLI's own CPU grows too
      if (one("a1").state === "flagged_stuck") a1Flagged = true;
      expect(one("b1").state).toBe("running");
      expect(one("b1").inTool?.cpuActive).toBe(true);
      expect(one("a1").inTool?.cpuActive).toBe(false);
      if (a1Flagged) break;
    }
    expect(a1Flagged).toBe(true);
    expect(wall - lastSign).toBeLessThanOrEqual(30_000 + 10_000 + 4_000);
    expect(one("a1").episode?.flagReason).toBe("tool_no_cpu");
    expect(stateLog("b1")).not.toContain("silent");
  });

  it("req 4: a growth of exactly watchdogCpuLifeMs counts, one ms less does not", async () => {
    await boot();
    start("a1");
    toolOf("a1", "t1");
    addProc(7001, wall + 100, 49);
    sample(); // the process is new: its first sample is all it has
    step(10_000);
    expect(one("a1").inTool?.cpuActive).toBe(false);
    const proc = procs.get(7001);
    if (proc) proc.grow = 50;
    step(10_000);
    expect(one("a1").inTool?.cpuActive).toBe(true);
    expect(one("a1").lastSignAt).toBe(toTime(wall));
  });

  it("req 4: processes of the subagent's tool children inherit the attribution", async () => {
    await boot();
    start("a1");
    toolOf("a1", "t1");
    addProc(7001, wall + 100, 0); // zsh
    addProc(7002, wall + 200, 0, 7001); // bash
    addProc(7003, wall + 300, 800, 7002); // python busy loop
    step(10_000);
    expect(one("a1").inTool?.cpuActive).toBe(true);
  });

  it("req 4: tools of different agents starting <1 s apart share a process, logged once as ambiguous_cpu", async () => {
    await boot();
    start("a1");
    start("b1");
    toolOf("a1", "ta1");
    toolOf("b1", "tb1", "Bash", 300);
    addProc(8001, wall + 100, 500);
    step(10_000);
    step(10_000);
    expect(one("a1").inTool?.cpuActive).toBe(true);
    expect(one("b1").inTool?.cpuActive).toBe(true);
    const ambiguous = logRows().filter((row) => row.kind === "ambiguous_cpu");
    expect(ambiguous).toHaveLength(1);
    expect(ambiguous[0]?.detail).toMatchObject({ pid: 8001 });
  });

  it("req 4: a ps failure gives no CPU sign that tick (no sample, the clock goes on)", async () => {
    await boot();
    start("a1");
    toolOf("a1", "t1");
    addProc(7001, wall + 100, 1_000);
    step(10_000);
    expect(one("a1").state).toBe("running");
    // Three ticks without a sample: silence builds from the last CPU sign.
    tick(10_000);
    tick(10_000);
    expect(one("a1").state).toBe("silent");
  });

  // ---- req 5 ----------------------------------------------------------------------------------

  function request(agentId: string | null, requestId = "req_1"): PermissionRequestFrame {
    return {
      t: "permission.request",
      requestId,
      toolUseId: "t1",
      toolName: "Bash",
      agentId,
      inputPreview: "{}",
      input: {},
      suggestions: [],
      decisionReason: null,
      at: new Date(wall).toISOString(),
    } as PermissionRequestFrame;
  }

  it("req 5: an open E03 request with its agentId pauses the clock past watchdogFlagMs, calling_user, and its answer is a sign of life", async () => {
    await boot();
    start("a1");
    toolOf("a1", "t1");
    api.attention.hostPermission(S1, request("a1"));
    expect(api.attention.openSummaries().map((r) => r.agentId)).toEqual(["a1"]);
    for (let i = 0; i < 8; i += 1) {
      tick(10_000); // 80 s > watchdogFlagMs
      expect(one("a1").state).toBe("running");
      expect(one("a1").activity.kind).toBe("calling_user");
    }
    expect(kinds("a1")).not.toContain("silence_start");
    const resumed = wall;
    api.attention.hostPermission(S1, {
      t: "permission.closed",
      requestId: "req_1",
      reason: "interrupted",
    });
    tick(1_000); // the pause ended at the resolution itself: lastSign = then
    expect(one("a1").lastSignAt).toBe(toTime(resumed));
    expect(one("a1").activity.kind).not.toBe("calling_user");
    tick(13_000);
    expect(one("a1").state).toBe("running");
    tick(1_000);
    expect(one("a1").state).toBe("silent");
    expect(one("a1").silentSince).toBe(toTime(resumed));
  });

  it("req 5: with an own PermissionRequest hook and an E03 request, the request's resolution ends the pause: silent and flagged after it", async () => {
    await boot();
    start("a1");
    toolOf("a1", "t1");
    asAgent("PermissionRequest", "a1", { tool_name: "Bash", tool_use_id: "t1" });
    api.attention.hostPermission(S1, request("a1"));
    for (let i = 0; i < 5; i += 1) tick(10_000);
    expect(one("a1").state).toBe("running");
    expect(one("a1").activity.kind).toBe("calling_user");
    // Approved in the hub; the tool then hangs and no further hook arrives.
    const resolved = wall;
    api.attention.hostPermission(S1, {
      t: "permission.closed",
      requestId: "req_1",
      reason: "interrupted",
    });
    tick(1_000);
    expect(one("a1").lastSignAt).toBe(toTime(resolved));
    expect(one("a1").activity.kind).not.toBe("calling_user");
    tick(13_000);
    expect(one("a1").state).toBe("running");
    tick(1_000);
    expect(one("a1").state).toBe("silent");
    tick(15_000);
    expect(one("a1").state).toBe("flagged_stuck");
    expect(one("a1").episode?.silentSince).toBe(toTime(resolved));
  });

  it("req 5: a request of the main agent does not pause a subagent", async () => {
    await boot();
    start("a1");
    toolOf("a1", "t1");
    api.attention.hostPermission(S1, request(null));
    tick(30_000);
    expect(one("a1").state).toBe("flagged_stuck");
  });

  it("req 5: an own PermissionRequest pauses until its PostToolUse, which is a sign of life", async () => {
    await boot();
    start("a1");
    toolOf("a1", "t1");
    asAgent("PermissionRequest", "a1", { tool_name: "Bash", tool_use_id: "t1" });
    for (let i = 0; i < 8; i += 1) tick(10_000);
    expect(one("a1").state).toBe("running");
    expect(one("a1").activity.kind).toBe("calling_user");
    toolDone("a1", "t1");
    expect(one("a1").activity.kind).not.toBe("calling_user");
    expect(one("a1").lastSignAt).toBe(toTime(wall));
    tick(15_000);
    expect(one("a1").state).toBe("silent");
  });

  it("req 5: a pause that starts while silent clears the episode as recovered", async () => {
    await boot();
    start("a1");
    toolOf("a1", "t1");
    tick(16_000);
    expect(one("a1").state).toBe("silent");
    asAgent("PermissionRequest", "a1", { tool_name: "Bash", tool_use_id: "t1" });
    expect(one("a1").state).toBe("running");
    expect(one("a1").episode?.outcome).toBe("recovered");
  });

  // ---- req 6 ----------------------------------------------------------------------------------

  it("req 6: an own hook clears silent and flagged_stuck: recovered, cleared row, metric closed", async () => {
    await boot();
    start("a1");
    start("b1");
    toolOf("a1", "t1");
    toolOf("b1", "t2");
    tick(16_000);
    expect(one("a1").state).toBe("silent");
    toolDone("a1", "t1"); // a1 recovers while silent; b1 stays silent on
    const a1 = one("a1");
    expect(a1.state).toBe("running");
    expect(a1.silentSince).toBeNull();
    expect(a1.episode).toMatchObject({ outcome: "recovered", endedAt: toTime(wall) });
    expect(logRows().filter((r) => r.kind === "cleared")).toHaveLength(1);
    expect(silenceMetrics().map((m) => m.origin)).toEqual(["recovered", null]);
    // b1 goes on to be flagged, then recovers: the metric row keeps origin flagged.
    tick(15_000);
    expect(one("b1").state).toBe("flagged_stuck");
    toolDone("b1", "t2");
    expect(one("b1").state).toBe("running");
    expect(one("b1").episode).toMatchObject({ outcome: "recovered", flagReason: "tool_no_cpu" });
    // a1 went silent again 15 s after it recovered: a new episode, open.
    expect(silenceMetrics().map((m) => m.origin)).toEqual(["recovered", "flagged", null]);
    expect(counts()).toMatchObject({ silent: 1, flagged: 0 }); // only a1's second episode
    expect(logRows().filter((r) => r.kind === "cleared")).toHaveLength(2);
  });

  it("req 6: trace growth clears a silent subagent (one stat per tick; the first sets the baseline)", async () => {
    await boot();
    start("a1");
    toolOf("a1", "t1");
    files.sizes.set("a1", 100);
    tick(10_000); // baseline, no sign
    tick(6_000);
    expect(one("a1").state).toBe("silent");
    files.sizes.set("a1", 160);
    tick(1_000);
    expect(one("a1").state).toBe("running");
    expect(one("a1").lastSignAt).toBe(toTime(wall));
    expect(one("a1").episode?.outcome).toBe("recovered");
    tick(10_000); // no growth: no sign
    expect(one("a1").lastSignAt).not.toBe(toTime(wall));
  });

  it("matrix: a subagent that finishes mid-episode is finished, the episode and metric close with outcome finished", async () => {
    await boot();
    start("a1");
    start("b1");
    toolOf("a1", "t1");
    toolOf("b1", "t2");
    tick(16_000);
    asAgent("SubagentStop", "a1");
    const a1 = one("a1");
    expect(a1.state).toBe("finished");
    expect(a1.episode).toMatchObject({ outcome: "finished" });
    expect(a1.silentSince).toBeNull();
    expect(logRows().find((r) => r.kind === "finished" && r.agentId === "a1")).toMatchObject({
      episodeId: a1.episode?.episodeId,
      fromState: "silent",
      toState: "finished",
      reason: "stopped",
    });
    // b1 is flagged first, then finishes: the metric row keeps origin flagged.
    tick(15_000);
    expect(one("b1").state).toBe("flagged_stuck");
    asAgent("SubagentStop", "b1");
    expect(silenceMetrics().map((m) => m.origin)).toEqual(["finished", "flagged"]);
    expect(counts()).toMatchObject({ running: 0, silent: 0, flagged: 0 });
  });

  // ---- req 7 ----------------------------------------------------------------------------------

  it("req 7: a wake reconcile restarts the clock: the episode ends reset and no flag comes before a full watchdogFlagMs of fresh silence", async () => {
    await boot();
    start("a1");
    toolOf("a1", "t1");
    tick(20_000);
    expect(one("a1").state).toBe("silent");
    advance(3_600_000); // the Mac slept for an hour (injected wall-clock jump)
    api.watchdog.reconcile();
    const a1 = one("a1");
    expect(a1.state).toBe("running");
    expect(a1.lastSignAt).toBe(toTime(wall));
    expect(a1.episode?.outcome).toBe("reset");
    expect(logRows().filter((r) => r.kind === "reset")).toHaveLength(1);
    expect(silenceMetrics()).toEqual([
      expect.objectContaining({ origin: "reset", ended_at: wall }),
    ]);
    tick(14_000);
    expect(one("a1").state).toBe("running");
    tick(1_000);
    expect(one("a1").state).toBe("silent");
    tick(14_000);
    expect(one("a1").state).toBe("silent");
    tick(1_000);
    expect(one("a1").state).toBe("flagged_stuck");
    expect(stateLog("a1")).not.toContain("flagged_stuck-before");
  });

  it("req 7: after a restart two siblings with the same silentSince each close their own metric row", async () => {
    await boot();
    start("a1");
    start("b1");
    toolOf("a1", "t1");
    toolOf("b1", "t2");
    tick(20_000);
    expect(silenceMetrics()).toHaveLength(2);
    api.db
      .prepare("UPDATE metric_events SET started_at = 5000 WHERE name = 'subagent.silence'")
      .run();
    api.db.prepare("UPDATE subagents SET silent_since = 5000").run();
    const rebooted = new WatchdogDomain({
      db: api.db,
      bus: api.bus,
      log: api.log,
      roster: api.roster,
      files,
      config: { ...DEFAULT_WATCHDOG_CONFIG, ...SCALED },
      silence: api.metrics.silence,
      clock: { wall: () => wall, mono: () => mono },
    });
    rebooted.boot();
    rebooted.reconcile();
    expect(silenceMetrics().map((m) => m.origin)).toEqual(["reset", "reset"]);
    rebooted.stop();
  });

  it("req 7: a core restart keeps the open tool, rebuilds the episode and restarts clocks; a CPU-busy tool is never flagged", async () => {
    await boot();
    start("a1"); // silent for 20 s when the core restarts
    toolOf("a1", "t1");
    start("b1"); // a CPU-busy tool when the core restarts
    toolOf("b1", "t2");
    addProc(7001, wall + 100, 1_000);
    tick(20_000);
    expect(one("a1").state).toBe("silent");
    const before = { a1: one("a1"), b1: one("b1") };
    const rebooted = new WatchdogDomain({
      db: api.db,
      bus: api.bus,
      log: api.log,
      roster: api.roster,
      files,
      config: { ...DEFAULT_WATCHDOG_CONFIG, ...SCALED },
      silence: api.metrics.silence,
      cliPid: (sessionId) => api.roster.cliPid(sessionId),
      clock: { wall: () => wall, mono: () => mono },
    });
    advance(5_000); // the downtime
    rebooted.boot();
    const stored = rebooted.summaries(wall).find((s) => s.agentId === "a1");
    expect(stored?.state).toBe("silent");
    expect(stored?.inTool?.name).toBe("Bash");
    expect(stored?.episode?.episodeId).toBe(before.a1.episode?.episodeId);
    rebooted.reconcile();
    const a1 = rebooted.summaries(wall).find((s) => s.agentId === "a1");
    expect(a1?.state).toBe("running");
    expect(a1?.inTool?.name).toBe("Bash");
    expect(a1?.lastSignAt).toBe(toTime(wall));
    expect(a1?.episode?.outcome).toBe("reset");
    expect(silenceMetrics()[0]?.origin).toBe("reset");
    // b1 keeps counting the CPU of its tool across the restart: never silent in 60 s.
    for (let i = 0; i < 6; i += 1) {
      advance(10_000);
      const proc = procs.get(7001) as Proc;
      proc.cpu += proc.grow;
      rebooted.cpuSample(
        [
          { pid: CLI_PID, ppid: 1, cpuMs: 0, elapsedMs: 3_600_000 },
          {
            pid: 7001,
            ppid: CLI_PID,
            cpuMs: proc.cpu,
            elapsedMs: Math.floor((wall - proc.startedAt) / 1000) * 1000,
          },
        ],
        wall,
      );
      rebooted.tick();
      const b1 = rebooted.summaries(wall).find((s) => s.agentId === "b1");
      expect(b1?.state).toBe("running");
      expect(b1?.inTool).toMatchObject({ name: "Bash", cpuActive: true });
    }
    rebooted.stop();
  });

  // ---- review pass 2 (follow-up) ---------------------------------------------------------------

  const pollRow = (status: "busy" | "waiting" | "idle") =>
    ({
      cwd: root,
      kind: "interactive",
      startedAt: wall - 600_000,
      pid: CLI_PID,
      sessionId: S1,
      status,
      ...(status === "waiting" ? { waitingFor: "permission prompt" } : {}),
    }) as never;
  const poll = (status: "busy" | "waiting" | "idle", advanceMs = 1_000) => {
    advance(advanceMs);
    return api.apply({
      kind: "poll",
      rows: [pollRow(status)],
      startedAt: { wall, mono },
      endedAt: { wall: wall + 50, mono: mono + 50 },
      previousStartedAt: null,
    });
  };

  it("H1: a terminal approval (no hook) ends the pause when the roster record leaves waiting/permission_prompt", async () => {
    await boot();
    start("a1");
    toolOf("a1", "t1");
    asAgent("PermissionRequest", "a1", { tool_name: "Bash", tool_use_id: "t1" });
    expect(api.roster.wireSession(S1)?.waitingFor).toBe("permission_prompt");
    for (let i = 0; i < 8; i += 1) tick(10_000);
    expect(one("a1").state).toBe("running");
    expect(one("a1").activity.kind).toBe("calling_user");
    poll("busy");
    expect(api.roster.wireSession(S1)?.state).toBe("working");
    const resolved = wall;
    expect(one("a1").lastSignAt).toBe(toTime(resolved));
    expect(one("a1").activity.kind).not.toBe("calling_user");
    tick(16_000);
    expect(one("a1").state).toBe("silent");
    expect(one("a1").silentSince).toBe(toTime(resolved));
    tick(15_000);
    expect(one("a1").state).toBe("flagged_stuck");
  });

  it("H1: a roster record that stays waiting keeps the pause", async () => {
    await boot();
    start("a1");
    toolOf("a1", "t1");
    asAgent("PermissionRequest", "a1", { tool_name: "Bash", tool_use_id: "t1" });
    poll("waiting");
    for (let i = 0; i < 8; i += 1) tick(10_000);
    expect(one("a1").state).toBe("running");
  });

  it("M1: a request that opens and resolves between two ticks still ends the pause set by the own hook", async () => {
    await boot();
    start("a1");
    toolOf("a1", "t1");
    tick(5_000);
    asAgent("PermissionRequest", "a1", { tool_name: "Bash", tool_use_id: "t1" });
    api.attention.hostPermission(S1, request("a1"));
    api.attention.hostPermission(S1, {
      t: "permission.closed",
      requestId: "req_1",
      reason: "interrupted",
    });
    const resolved = wall;
    // The tool then hangs and no hook follows: silence runs from the resolution.
    tick(16_000);
    expect(one("a1").state).toBe("silent");
    expect(one("a1").silentSince).toBe(toTime(resolved));
    tick(15_000);
    expect(one("a1").state).toBe("flagged_stuck");
  });

  it("M2: after a permission wait the approved tool's own process is credited, not a parent's tool started during the wait", async () => {
    await boot();
    mainTool("tm_agent", "Agent");
    start("a1");
    toolOf("a1", "t1");
    asAgent("PermissionRequest", "a1", { tool_name: "Bash", tool_use_id: "t1" });
    advance(5_000);
    mainTool("tm_bash"); // the parent works during the wait
    addProc(7002, wall + 100, 0);
    advance(20_000);
    poll("busy"); // approved in the terminal
    addProc(7001, wall + 100, 1_000); // the approved tool's busy process starts after the approval
    for (let i = 0; i < 8; i += 1) {
      step(5_000);
      expect(one("a1").state).toBe("running");
    }
    expect(one("a1").inTool?.cpuActive).toBe(true);
  });

  it("M2: attribute() skips tools that ended before the process started and uses the ready time", () => {
    const rec = (id: string, startWall: number, endWall: number | null, readyWall?: number) => ({
      toolUseId: id,
      agentId: id,
      name: "Bash",
      startWall,
      endWall,
      ...(readyWall === undefined ? {} : { readyWall }),
    });
    expect(attribute([rec("a", 1_000, 2_000)], 5_000).ids).toEqual([]);
    expect(attribute([rec("a", 1_000, 5_000)], 5_000).ids).toEqual(["a"]);
    // `b` started at 6 000 but was ready only at 20 000; the process at 10 000 is `c`'s.
    expect(attribute([rec("c", 8_000, null), rec("b", 6_000, null, 20_000)], 10_000).ids).toEqual([
      "c",
    ]);
    expect(attribute([rec("c", 8_000, null), rec("b", 6_000, null, 20_000)], 20_500).ids).toEqual([
      "b",
    ]);
  });

  it("L1: the first own tool's PostToolUse does not end the pause of another own tool still open", async () => {
    await boot();
    start("a1");
    toolOf("a1", "t1");
    toolOf("a1", "t2");
    asAgent("PermissionRequest", "a1", { tool_name: "Bash", tool_use_id: "t2" });
    toolDone("a1", "t1");
    for (let i = 0; i < 8; i += 1) tick(10_000);
    expect(one("a1").state).toBe("running");
    expect(one("a1").activity.kind).toBe("calling_user");
    toolDone("a1", "t2");
    expect(one("a1").activity.kind).not.toBe("calling_user");
  });

  it("L2: a core restart while the session waits on a permission prompt keeps the subagent paused", async () => {
    await boot();
    start("a1");
    toolOf("a1", "t1");
    asAgent("PermissionRequest", "a1", { tool_name: "Bash", tool_use_id: "t1" });
    const rebooted = new WatchdogDomain({
      db: api.db,
      bus: api.bus,
      log: api.log,
      roster: api.roster,
      files,
      config: { ...DEFAULT_WATCHDOG_CONFIG, ...SCALED },
      silence: api.metrics.silence,
      clock: { wall: () => wall, mono: () => mono },
    });
    rebooted.boot();
    rebooted.reconcile();
    for (let i = 0; i < 8; i += 1) {
      advance(10_000);
      rebooted.tick();
    }
    expect(rebooted.summaries(wall).find((s) => s.agentId === "a1")?.state).toBe("running");
    rebooted.stop();
  });

  it("L3: a PreToolUse that arrives after its own PostToolUse does not reopen the tool", async () => {
    await boot();
    start("a1");
    toolDone("a1", "t1");
    toolOf("a1", "t1"); // out of order
    expect(one("a1").inTool).toBeNull();
    tick(20_000);
    expect(one("a1").episode?.flagReason ?? null).toBeNull();
    tick(15_000);
    expect(one("a1").episode?.flagReason).toBe("no_output");
  });

  it("L5: an open metric row no stored silent subagent claims is closed at boot", async () => {
    await boot();
    start("a1");
    api.metrics.silence.open(S1, one("a1").projectId, wall - 1_000); // crashed between the row and the commit
    expect(silenceMetrics().map((m) => m.origin)).toEqual([null]);
    const rebooted = new WatchdogDomain({
      db: api.db,
      bus: api.bus,
      log: api.log,
      roster: api.roster,
      files,
      config: { ...DEFAULT_WATCHDOG_CONFIG, ...SCALED },
      silence: api.metrics.silence,
      clock: { wall: () => wall, mono: () => mono },
    });
    rebooted.boot();
    expect(silenceMetrics().map((m) => m.origin)).toEqual(["reset"]);
    rebooted.stop();
  });

  // ---- req 8 / matrix -------------------------------------------------------------------------

  it("req 8: watchdogEnabled false keeps the tree but never marks silence", async () => {
    await boot({ ...SCALED, enabled: false });
    start("a1");
    toolOf("a1", "t1");
    for (let i = 0; i < 10; i += 1) tick(10_000);
    expect(one("a1").state).toBe("running");
    expect(kinds("a1")).not.toContain("silence_start");
    expect(silenceMetrics()).toEqual([]);
    expect(counts()).toMatchObject({ running: 1, silent: 0, flagged: 0 });
  });

  // ---- req 9 ----------------------------------------------------------------------------------

  it("req 9: 10 running subagents cost one ps call per probe tick and one stat each, no process per subagent", async () => {
    await boot();
    for (let i = 0; i < 10; i += 1) {
      start(`a${i}`);
      toolOf(`a${i}`, `t${i}`);
      files.sizes.set(`a${i}`, 10);
    }
    let psCalls = 0;
    const probe = new ProcessProbe({
      livePids: () => [CLI_PID],
      onSignal: () => {},
      runPs: async () => {
        psCalls += 1;
        return { ok: true, stdout: `${CLI_PID} 1 0:01.00 01:00:00\n7001 ${CLI_PID} 0:00.00 00:05` };
      },
      onSample: (rows, at) => api.watchdog.cpuSample(rows, at),
    });
    await probe.sampleCpu();
    expect(psCalls).toBe(1);
    files.statCalls = 0;
    api.watchdog.tick();
    expect(files.statCalls).toBe(10);
    api.watchdog.tick();
    expect(files.statCalls).toBe(20);
    // A finished subagent costs no stat.
    asAgent("SubagentStop", "a0");
    api.watchdog.tick();
    expect(files.statCalls).toBe(29);
    expect(psCalls).toBe(1);
  });

  it("the watchdog log holds ids, states, times, codes and the tool name only (AD-18)", async () => {
    await boot();
    start("a1");
    toolOf("a1", "t1");
    tick(31_000);
    const text = JSON.stringify(logRows());
    expect(text).not.toContain(root);
    for (const row of logRows()) {
      expect(Object.keys(row.detail ?? {}).sort()).toEqual(
        row.kind === "silence_start" ? ["silentSince"] : row.kind === "flagged" ? ["tool"] : [],
      );
    }
  });
});
