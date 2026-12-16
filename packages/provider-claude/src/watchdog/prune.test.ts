/**
 * Memory pruning of the watchdog (maintenance 2137): one test per row of the I/O matrix, through
 * the test API with an injected clock; the prune never writes the store or publishes events.
 */
import type { EventEnvelope } from "@agent-hub/contract";
import { loadSubagents } from "@agent-hub/core/internal/store/subagents";
import { afterEach, describe, expect, it } from "vitest";
import { createTestApi, pairedDevice, type TestApi } from "../../../core/test/support/api.ts";
import { newCommandId } from "../../../core/test/support/device-client.ts";
import { createSandbox, type Sandbox } from "../../../core/test/support/sandbox.ts";
import type { HookEventName } from "../hook-ingress/meta.ts";

const S1 = "11111111-1111-4111-8111-111111111111";
const DAY = 86_400_000;
const FIVE_MIN = 5 * 60_000;

describe("watchdog prune", () => {
  let api: TestApi;
  let sandbox: Sandbox;
  let root: string;
  let events: EventEnvelope[];
  let wall = 0;
  let mono = 0;
  let anchor = 0;

  afterEach(async () => {
    await api?.close();
    api = undefined as never;
    sandbox?.remove();
  });

  async function boot(): Promise<void> {
    sandbox = createSandbox("prune");
    wall = Date.now();
    mono = 100_000;
    api = await createTestApi({
      homeDir: sandbox.dir("home"),
      watchdogClock: { wall: () => wall, mono: () => mono },
    });
    const client = await pairedDevice(api);
    root = sandbox.dir("home/proj-a");
    await client.command("projects.register", { commandId: newCommandId(), path: root });
    events = [];
    api.bus.subscribe((event) => events.push(event));
    hook("SessionStart");
  }

  function hook(event: HookEventName, meta: Record<string, string> = {}) {
    wall += 10;
    mono += 10;
    anchor = wall;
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
      pid: 4242,
      at: { wall, mono },
    });
  }
  const agent = { agent_type: "general-purpose" };
  const start = (id: string) => hook("SubagentStart", { agent_id: id, ...agent });
  const stop = (id: string) => hook("SubagentStop", { agent_id: id, ...agent });
  const total = () => Object.values(api.watchdog.counts(S1)).reduce((a, b) => a + b, 0);
  /** Subagents held in memory (finished ones too): read at the last hook's time, inside the roster window. */
  const agentIds = () => api.watchdog.summaries(anchor).map((s) => s.agentId);
  const isSubagentOrSession = (e: EventEnvelope) =>
    e.type.startsWith("subagent.") || e.type === "session.updated";
  const rows = () => loadSubagents(api.db).filter((r) => r.sessionId === S1);

  /** Both subagents finished, the session ended; the first tick (prune runs there) is done. */
  async function ended(): Promise<void> {
    await boot();
    start("old");
    stop("old");
    hook("SessionEnd");
    api.watchdog.tick(); // first prune: nothing is old yet
    events.length = 0;
  }
  const later = (ms: number) => {
    wall += ms;
    mono += ms;
  };

  it("drops an old finished subagent of an ended session, no event, store untouched", async () => {
    await ended();
    expect(agentIds()).toEqual(["old"]);
    const before = rows();
    expect(before).toHaveLength(1);
    later(31 * DAY);
    api.watchdog.tick();
    expect(agentIds()).toEqual([]);
    expect(total()).toBe(0);
    expect(events.filter(isSubagentOrSession)).toEqual([]);
    expect(rows()).toEqual(before);
  });

  it("keeps a finished subagent of an ended session younger than 30 days", async () => {
    await ended();
    later(29 * DAY);
    api.watchdog.tick();
    expect(agentIds()).toEqual(["old"]);
  });

  it("keeps a finished subagent of a live session whatever its age", async () => {
    await boot();
    start("old");
    stop("old");
    later(31 * DAY);
    hook("Notification", { notification_type: "idle_prompt" });
    expect(api.roster.entry(S1)?.record.live).toBe(true);
    api.watchdog.tick();
    expect(agentIds()).toEqual(["old"]);
  });

  it("drops every key of a session the roster no longer holds, whatever the state", async () => {
    await boot();
    start("run");
    start("done");
    stop("done");
    hook("PreToolUse", { tool_name: "Bash", tool_use_id: "m1" }); // fills `tools` of the session
    const keys = () => {
      const w = api.watchdog as unknown as Record<string, Map<string, unknown>>;
      const held = (name: string) => [...w[name].keys()].filter((k) => k.startsWith(S1));
      return [
        "tracked",
        "bySession",
        "published",
        "publishedCounts",
        "pending",
        "openAgentCalls",
        "turnEnded",
        "tools",
        "waitingPermission",
      ].flatMap((name) => held(name).map((k) => `${name}:${k}`));
    };
    expect(keys().length).toBeGreaterThan(3);
    const projectId = api.roster.entry(S1)?.record.projectId as string;
    api.roster.forgetProject(projectId);
    expect(api.roster.entry(S1)).toBeUndefined();
    const before = rows();
    events.length = 0;
    api.watchdog.tick();
    expect(keys()).toEqual([]);
    expect(total()).toBe(0);
    expect(events.filter(isSubagentOrSession)).toEqual([]);
    expect(rows()).toEqual(before);
  });

  it("does not prune before 5 minutes (monotonic) have passed", async () => {
    await ended(); // the first tick pruned at this mono time
    wall += 31 * DAY; // wall is old, mono moved only 1 s since the last prune
    mono += 1_000;
    api.watchdog.tick();
    expect(agentIds()).toEqual(["old"]);
    mono += FIVE_MIN;
    api.watchdog.tick();
    expect(agentIds()).toEqual([]);
  });

  it("tracks a later SubagentStart of the session normally after its last subagent was pruned", async () => {
    await ended();
    later(31 * DAY);
    api.watchdog.tick();
    expect(agentIds()).toEqual([]);
    hook("SessionStart");
    start("fresh");
    expect(agentIds()).toEqual(["fresh"]);
    expect(api.watchdog.counts(S1)).toMatchObject({ running: 1 });
  });
});
