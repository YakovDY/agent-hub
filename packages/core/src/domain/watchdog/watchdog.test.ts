/**
 * The generic watchdog on its own (FB-49 P3b, AD-108): a fake roster and a fake clock, no Claude
 * code. It proves a second provider can drive the silence clock, the pause and the status ask
 * through `SubagentPort` alone.
 */
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSandbox, type Sandbox } from "../../../test/support/sandbox.ts";
import { EventBus } from "../../events/bus.ts";
import type { Logger } from "../../log.ts";
import { type Db, openStore } from "../../store/db.ts";
import { loadSubagents } from "../../store/subagents.ts";
import { loadSessionEvents } from "../../store/watchdog-events.ts";
import type { Roster } from "../roster.ts";
import { type AskOutcome, SubagentWatchdog } from "./watchdog.ts";

const S1 = "11111111-1111-4111-8111-111111111111";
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

const quiet: Logger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  stderrOnly() {},
};

/** A roster with one live, idle session that can take a message. */
const roster = {
  entry: () => ({ record: { live: true, state: "idle", waitingFor: null } }),
  isInRoster: () => true,
  steer: () => ({ message: true, reason: null }),
  wireIfInRoster: () => null,
} as unknown as Roster;

describe("SubagentWatchdog without a provider half", () => {
  let sandbox: Sandbox;
  let db: Db;
  let wall = 0;
  let mono = 0;
  let sent: Array<{ sessionId: string; text: string; origin: string }>;
  let updates: Array<{ state: string; activity: { kind: string } }>;
  let reply: () => Promise<AskOutcome>;

  beforeEach(async () => {
    sandbox = createSandbox("watchdog-core");
    db = await openStore({ path: join(sandbox.root, "hub.db"), backupDir: sandbox.root });
    db.exec("PRAGMA foreign_keys = OFF");
    wall = 1_000_000;
    mono = 100_000;
    sent = [];
    reply = async () => ({ ok: true, delivery: "host", messageId: null });
  });

  afterEach(() => {
    db.close();
    sandbox.remove();
  });

  function create(waits?: () => ReadonlySet<string>) {
    const bus = new EventBus({ epoch: "ep_test" });
    updates = [];
    bus.subscribe((event) => {
      if (event.type === "subagent.updated") {
        updates.push(
          (event.data as { subagent: { state: string; activity: { kind: string } } }).subagent,
        );
      }
    });
    return new SubagentWatchdog({
      db,
      bus,
      log: quiet,
      roster,
      clock: { wall: () => wall, mono: () => mono },
      config: CONFIG,
      message: async (message) => {
        sent.push(message);
        return reply();
      },
      ...(waits ? { openAgentWaits: waits } : {}),
    });
  }

  function track(core: SubagentWatchdog) {
    const batch = core.begin(wall, mono);
    const t = core.track(batch, {
      sessionId: S1,
      agentId: "a1",
      projectId: "prj_1",
      agentType: "general-purpose",
      shape: "background",
      parentToolUseId: null,
      transcriptPath: null,
    });
    core.end(batch, { evaluate: true });
    return t;
  }

  const stateOf = (core: SubagentWatchdog) => core.summaries(wall)[0]?.state;
  const advance = (ms: number) => {
    wall += ms;
    mono += ms;
  };

  it("goes silent, then flagged, and a sign makes it running again", () => {
    const core = create();
    const t = track(core);
    advance(500);
    core.tick();
    expect(stateOf(core)).toBe("running");
    advance(500);
    core.tick();
    expect(stateOf(core)).toBe("silent");
    advance(1_000);
    core.tick();
    expect(core.summaries(wall)[0]?.state).toBe("flagged_stuck");
    expect(core.summaries(wall)[0]?.episode?.flagReason).toBe("no_output");

    const batch = core.begin(wall, mono);
    core.sign(batch, t);
    core.end(batch, { evaluate: true });
    const summary = core.summaries(wall)[0];
    expect(summary?.state).toBe("running");
    expect(summary?.episode?.outcome).toBe("recovered");
    expect(loadSubagents(db)[0]?.state).toBe("running");
    expect(updates.at(-1)).toMatchObject({ state: "running" });
  });

  it("stays running while waiting for the user and restarts the clock at the end of the wait", () => {
    const core = create();
    const t = track(core);
    let batch = core.begin(wall, mono);
    core.waitForUser(batch, t, true, "Bash");
    core.end(batch, { evaluate: true });
    expect(updates.at(-1)?.activity.kind).toBe("calling_user");
    advance(5_000);
    core.tick();
    expect(stateOf(core)).toBe("running");
    expect(core.summaries(wall)[0]?.activity.kind).toBe("calling_user");
    expect(loadSubagents(db)[0]?.state).toBe("running");

    batch = core.begin(wall, mono);
    core.waitForUser(batch, t, false);
    core.end(batch, { evaluate: true });
    advance(900);
    core.tick();
    expect(stateOf(core)).toBe("running");
    advance(200);
    core.tick();
    expect(stateOf(core)).toBe("silent");
  });

  it("asks through the message option with origin watchdog", async () => {
    const core = create();
    track(core);
    advance(1_000);
    core.tick();
    expect(stateOf(core)).toBe("silent");

    const result = await core.askStatus(S1, "a1");
    expect(result.ok).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.origin).toBe("watchdog");
    expect(sent[0]?.text).toContain("agent-hub status check");
    expect(stateOf(core)).toBe("status_asked");
    expect(loadSessionEvents(db, S1).map((row) => row.kind)).toContain("ask_sent");
  });

  it("refuses 502 channel_failed when the message throws, leaving the state", async () => {
    const core = create();
    track(core);
    advance(1_000);
    core.tick();
    reply = async () => {
      throw new Error("gone");
    };

    const result = await core.askStatus(S1, "a1");
    expect(result).toMatchObject({ ok: false, status: 502, code: "channel_failed" });
    expect(stateOf(core)).toBe("silent");
    expect(loadSessionEvents(db, S1).map((row) => row.kind)).not.toContain("ask_sent");
  });
});

describe("SubagentWatchdog options of a second instance (FB-49 P12)", () => {
  let sandbox: Sandbox;
  let db: Db;
  let wall = 1_000_000;
  let mono = 100_000;

  beforeEach(async () => {
    sandbox = createSandbox("watchdog-options");
    db = await openStore({ path: join(sandbox.root, "hub.db"), backupDir: sandbox.root });
    db.exec("PRAGMA foreign_keys = OFF");
    wall = 1_000_000;
    mono = 100_000;
  });

  afterEach(() => {
    db.close();
    sandbox.remove();
  });

  const S2 = "22222222-2222-4222-8222-222222222222";

  function make(extra: Partial<ConstructorParameters<typeof SubagentWatchdog>[0]> = {}) {
    return new SubagentWatchdog({
      db,
      bus: new EventBus({ epoch: "ep_test" }),
      log: quiet,
      roster,
      clock: { wall: () => wall, mono: () => mono },
      config: CONFIG,
      message: async () => ({ ok: true, delivery: "host", messageId: null }),
      ...extra,
    });
  }

  function trackIn(core: SubagentWatchdog, sessionId: string, agentId: string) {
    const batch = core.begin(wall, mono);
    const t = core.track(batch, {
      sessionId,
      agentId,
      projectId: "prj_1",
      agentType: "agent",
      shape: "background",
      parentToolUseId: null,
      transcriptPath: null,
    });
    core.end(batch, { evaluate: true });
    return t;
  }

  it("boot loads only the sessions `owns` names", () => {
    const first = make();
    trackIn(first, S1, "a1");
    trackIn(first, S2, "a2");
    const second = make({ owns: (id) => id === S2 });
    second.boot();
    expect(second.summaries(wall).map((s) => s.agentId)).toEqual(["a2"]);
    const all = make();
    all.boot();
    expect(all.summaries(wall)).toHaveLength(2);
  });

  it("`watches` false never makes a subagent silent; true keeps today's behaviour", () => {
    const off = make({ watches: () => false });
    trackIn(off, S1, "a1");
    wall += 10_000;
    mono += 10_000;
    off.tick();
    expect(off.summaries(wall)[0]?.state).toBe("running");
    const on = make({ watches: () => true });
    on.boot();
    wall += 10_000;
    mono += 10_000;
    on.tick();
    expect(on.summaries(wall)[0]?.state).not.toBe("running");
  });

  it("`steer` narrows the ask: no message channel refuses the ask", async () => {
    const core = make({
      steer: (_id, base) => ({ ...base, message: false, reason: "capability_absent" }),
    });
    trackIn(core, S1, "a1");
    wall += 1_000;
    mono += 1_000;
    core.tick();
    const result = await core.askStatus(S1, "a1");
    expect(result).toMatchObject({ ok: false, details: { reason: "no_message_channel" } });
  });

  it("closesOrphans false leaves the silence metrics' sweep to another instance", () => {
    const calls: string[] = [];
    const silence = { closeOrphans: () => calls.push("sweep") } as never;
    make({ silence, closesOrphans: false }).boot();
    expect(calls).toEqual([]);
    make({ silence }).boot();
    expect(calls).toEqual(["sweep"]);
  });
});
