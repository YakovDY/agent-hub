/**
 * FB-49 P12: the signs half for plugins, driving the generic watchdog (fake roster, fake clock).
 * Every row of the plan's subagent matrix.
 */
import { join } from "node:path";
import type { ProviderCapabilities } from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSandbox, type Sandbox } from "../../../test/support/sandbox.ts";
import { EventBus } from "../../events/bus.ts";
import type { Logger } from "../../log.ts";
import { type Db, openStore } from "../../store/db.ts";
import { loadSubagents } from "../../store/subagents.ts";
import { loadSessionEvents } from "../../store/watchdog-events.ts";
import type { Roster } from "../roster.ts";
import {
  MAX_RUNNING_PER_SESSION,
  PluginSubagents,
  routedWatchdog,
  SIGN_MIN_INTERVAL_MS,
} from "./plugin-subagents.ts";
import { SubagentWatchdog } from "./watchdog.ts";

const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {}, stderrOnly() {} };
const CONFIG = {
  enabled: true,
  silentMs: 1_000,
  flagMs: 2_000,
  longRunningMs: 3_600_000,
  cpuLifeMs: 50,
  autoAsk: false,
  askMs: 1_000,
  askDailyCap: 20,
};

interface Sess {
  provider: string;
  live: boolean;
}

describe("PluginSubagents", () => {
  let sandbox: Sandbox;
  let db: Db;
  let wall: number;
  let mono: number;
  let sessions: Map<string, Sess>;
  let caps: Record<string, ProviderCapabilities | null>;
  let drops: string[];
  let sent: Array<{ sessionId: string; origin: string }>;
  let core: SubagentWatchdog;
  let plugin: PluginSubagents;

  const roster = {
    entry: (id: string) => {
      const s = sessions.get(id);
      return s
        ? { record: { ...s, projectId: "prj_1", state: "idle", waitingFor: null } }
        : undefined;
    },
    isInRoster: (id: string) => sessions.has(id),
    steer: () => ({ message: true, reason: null }),
    wireIfInRoster: () => null,
  } as unknown as Roster;

  const withWatchdog = (signs: string[], message = true): ProviderCapabilities =>
    ({ message, subagents: { watchdog: { signs } } }) as unknown as ProviderCapabilities;

  const advance = (ms: number) => {
    wall += ms;
    mono += ms;
  };

  const upsert = (agentId: string, extra: Record<string, unknown> = {}, session = "ref:s1") =>
    plugin.upsert("ref", session, {
      sessionId: session,
      agentId,
      state: "running",
      ...extra,
    } as never);

  const state = (agentId = "a1") => core.summaries(wall).find((s) => s.agentId === agentId)?.state;

  beforeEach(async () => {
    sandbox = createSandbox("plugin-subagents");
    db = await openStore({ path: join(sandbox.root, "hub.db"), backupDir: sandbox.root });
    db.exec("PRAGMA foreign_keys = OFF");
    wall = 1_000_000;
    mono = 100_000;
    sessions = new Map([
      ["ref:s1", { provider: "ref", live: true }],
      ["oth:s1", { provider: "oth", live: true }],
    ]);
    caps = { ref: withWatchdog(["event", "output", "cpu"]), oth: null };
    drops = [];
    sent = [];
    const clock = { wall: () => wall, mono: () => mono };
    let pluginRef: PluginSubagents | undefined;
    core = new SubagentWatchdog({
      db,
      bus: new EventBus({ epoch: "ep_test" }),
      log: quiet,
      roster,
      clock,
      config: CONFIG,
      message: async (m) => {
        sent.push(m);
        return { ok: true, delivery: "host", messageId: null };
      },
      parent: () => ({ turnEnded: true, openAgentCall: false }),
      watches: (t) => pluginRef?.watches(t) ?? true,
      steer: (id, base) => pluginRef?.steer(id, base) ?? base,
    });
    plugin = new PluginSubagents({
      port: core,
      roster,
      clock,
      capabilities: (p) => caps[p] ?? null,
      drop: (_p, ev, code) => drops.push(`${ev}:${code}`),
    });
    pluginRef = plugin;
  });

  afterEach(() => {
    db.close();
    sandbox.remove();
  });

  it("an idle cpu sample does not use up the second of a real sign", () => {
    upsert("a1");
    const sign = (extra: Record<string, unknown>) =>
      plugin.sign("ref", "ref:s1", {
        sessionId: "ref:s1",
        agentId: "a1",
        at: new Date(wall).toISOString(),
        ...extra,
      } as never);
    advance(900);
    sign({ kind: "cpu", toolBusy: false });
    advance(50);
    sign({ kind: "output" });
    advance(900);
    core.tick();
    expect(state()).toBe("running");
  });

  it("a withdrawn watchdog clears a silent and a flagged subagent", () => {
    upsert("a1");
    advance(1_500);
    core.tick();
    expect(state()).toBe("silent");
    caps.ref = { message: true, subagents: {} } as unknown as ProviderCapabilities;
    plugin.watchdogGone("ref");
    expect(state()).toBe("running");
    advance(10_000);
    core.tick();
    expect(state()).toBe("running");
  });

  it("tracks a running subagent with defaults and ignores a first-sight finished", () => {
    upsert("a0", { state: "finished" });
    expect(core.summaries(wall)).toHaveLength(0);
    upsert("a1");
    const row = core.summaries(wall)[0];
    expect(row).toMatchObject({ agentId: "a1", agentType: "agent", shape: "unknown" });
    expect(state()).toBe("running");
  });

  it("drops an unknown, foreign or not-live session", () => {
    upsert("a1", {}, "nope");
    plugin.upsert("ref", "oth:s1", {
      sessionId: "oth:s1",
      agentId: "a1",
      state: "running",
    } as never);
    sessions.set("ref:s1", { provider: "ref", live: false });
    upsert("a1");
    expect(core.summaries(wall)).toHaveLength(0);
    expect(drops).toEqual([
      "subagent.upsert:session_unknown",
      "subagent.upsert:session_unknown",
      "subagent.upsert:session_not_live",
    ]);
  });

  it("goes silent, then flagged, and a sign makes it running again", () => {
    upsert("a1");
    advance(1_000);
    core.tick();
    expect(state()).toBe("silent");
    advance(1_000);
    core.tick();
    expect(state()).toBe("flagged_stuck");
    plugin.sign("ref", "ref:s1", {
      sessionId: "ref:s1",
      agentId: "a1",
      kind: "output",
      at: new Date(wall).toISOString(),
    } as never);
    expect(state()).toBe("running");
  });

  it("an identical repeat is not a sign of life, a change is", () => {
    upsert("a1", { openTool: null });
    advance(900);
    upsert("a1", { openTool: null });
    advance(100);
    core.tick();
    expect(state()).toBe("silent");
    upsert("a1", { agentType: "worker" });
    expect(state()).toBe("running");
  });

  it("a reopen restarts the clock without a sign, a closed tool and an open one set the activity", () => {
    upsert("a1");
    upsert("a1", { state: "finished" });
    expect(state()).toBe("finished");
    upsert("a1");
    expect(state()).toBe("running");
    upsert("a1", { openTool: "Bash" });
    expect(core.summaries(wall)[0]?.activity).toMatchObject({ tool: "Bash" });
    upsert("a1", { openTool: null });
    expect(core.summaries(wall)[0]?.activity.tool ?? null).toBeNull();
    const kinds = loadSessionEvents(db, "ref:s1").map((row) => row.kind);
    expect(kinds).toContain("reopened");
  });

  it("sign: only a declared kind, a running subagent, never backwards, future is now, once a second", () => {
    caps.ref = withWatchdog(["output"]);
    upsert("a1");
    plugin.sign("ref", "ref:s1", {
      sessionId: "ref:s1",
      agentId: "a1",
      kind: "cpu",
      at: new Date(wall).toISOString(),
    } as never);
    expect(drops).toEqual(["subagent.sign:sign_undeclared"]);
    advance(1_500);
    core.tick();
    expect(state()).toBe("silent");
    const future = new Date(wall + 3_600_000).toISOString();
    plugin.sign("ref", "ref:s1", {
      sessionId: "ref:s1",
      agentId: "a1",
      kind: "output",
      at: future,
    } as never);
    expect(state()).toBe("running");
    const signAt = core.get("ref:s1", "a1")?.row.lastSignAt ?? 0;
    expect(signAt).toBe(wall);
    // within a second of the last sign: ignored
    advance(SIGN_MIN_INTERVAL_MS - 1);
    plugin.sign("ref", "ref:s1", {
      sessionId: "ref:s1",
      agentId: "a1",
      kind: "output",
      at: new Date(wall).toISOString(),
    } as never);
    expect(core.get("ref:s1", "a1")?.row.lastSignAt).toBe(signAt);
    // an older time than the last sign: ignored
    advance(2_000);
    plugin.sign("ref", "ref:s1", {
      sessionId: "ref:s1",
      agentId: "a1",
      kind: "output",
      at: new Date(signAt - 5_000).toISOString(),
    } as never);
    expect(core.get("ref:s1", "a1")?.row.lastSignAt).toBe(signAt);
    // a foreign session or an unknown subagent: nothing
    plugin.sign("ref", "oth:s1", {
      sessionId: "oth:s1",
      agentId: "a1",
      kind: "output",
      at: new Date(wall).toISOString(),
    } as never);
    plugin.sign("ref", "ref:s1", {
      sessionId: "ref:s1",
      agentId: "zz",
      kind: "output",
      at: new Date(wall).toISOString(),
    } as never);
    expect(drops).toContain("subagent.sign:session_unknown");
  });

  it("a cpu sign without toolBusy counts as busy", () => {
    upsert("a1", { openTool: "Bash" });
    advance(1_500);
    plugin.sign("ref", "ref:s1", {
      sessionId: "ref:s1",
      agentId: "a1",
      kind: "cpu",
      at: new Date(wall).toISOString(),
    } as never);
    expect(core.get("ref:s1", "a1")?.cpuActive).toBe(true);
    advance(1_500);
    plugin.sign("ref", "ref:s1", {
      sessionId: "ref:s1",
      agentId: "a1",
      kind: "cpu",
      toolBusy: false,
      at: new Date(wall).toISOString(),
    } as never);
    expect(core.get("ref:s1", "a1")?.cpuActive).toBe(false);
  });

  it("without the watchdog capability there is a tree only: never silent or flagged", () => {
    caps.ref = { message: true, subagents: {} } as unknown as ProviderCapabilities;
    upsert("a1");
    advance(10_000);
    core.tick();
    expect(state()).toBe("running");
  });

  it("with a tool open and no cpu sign declared, the long tool is never flagged", () => {
    caps.ref = withWatchdog(["event", "output"]);
    upsert("a1", { openTool: "Bash" });
    advance(10_000);
    core.tick();
    expect(state()).toBe("running");
    upsert("a1", { openTool: null });
    advance(1_000);
    core.tick();
    expect(state()).toBe("silent");
  });

  it("the ask goes through message; no message capability is no_message_channel", async () => {
    upsert("a1", { shape: "background" });
    advance(1_000);
    core.tick();
    const ok = await core.askStatus("ref:s1", "a1");
    expect(ok.ok).toBe(true);
    expect(sent[0]?.origin).toBe("watchdog");
    caps.ref = withWatchdog(["event"], false);
    upsert("a2", { shape: "background" });
    advance(1_000);
    core.tick();
    const refused = await core.askStatus("ref:s1", "a2");
    expect(refused).toMatchObject({ ok: false });
    expect(refused).toMatchObject({ details: { reason: "no_message_channel" } });
  });

  it("the session ends: running subagents end session_gone; running again reopens", () => {
    upsert("a1");
    sessions.set("ref:s1", { provider: "ref", live: false });
    plugin.sessionGone("ref:s1");
    expect(state()).toBe("finished");
    expect(loadSubagents(db)[0]?.endReason).toBe("session_gone");
    sessions.set("ref:s1", { provider: "ref", live: true });
    upsert("a1");
    expect(state()).toBe("running");
  });

  it("limits unfinished subagents per session", () => {
    for (let i = 0; i < MAX_RUNNING_PER_SESSION + 5; i += 1) upsert(`a${i}`);
    expect(core.running()).toHaveLength(MAX_RUNNING_PER_SESSION);
    expect(drops).toContain("subagent.upsert:too_many");
  });

  it("reconcile ends the subagents of sessions no longer live and restarts the clocks", () => {
    upsert("a1");
    advance(900);
    sessions.set("ref:s2", { provider: "ref", live: true });
    upsert("a2", {}, "ref:s2");
    sessions.set("ref:s2", { provider: "ref", live: false });
    plugin.reconcile();
    expect(state("a2")).toBe("finished");
    advance(900);
    core.tick();
    expect(state("a1")).toBe("running");
  });

  it("providerGone ends only that provider's running subagents, reconciled", () => {
    upsert("a1");
    plugin.providerGone("ref");
    expect(loadSubagents(db)[0]?.endReason).toBe("reconciled");
    expect(drops).toEqual([]);
  });

  it("the composite routes by the session's provider and merges the summaries", () => {
    upsert("a1");
    const other = {
      counts: () => ({ running: 7 }),
      summaries: () => [],
      republish: () => undefined,
      askStatus: async () => ({ ok: false }),
      markFalseAlarm: () => ({ ok: false }),
    } as never;
    const routed = routedWatchdog({
      primary: other,
      plugins: core,
      isPrimary: (id) => id === "claude-session",
    });
    expect(routed.summaries(wall)).toHaveLength(1);
    expect(routed.counts("claude-session")).toEqual({ running: 7 });
    expect(routed.counts("ref:s1")).toMatchObject({ running: 1 });
  });
});
