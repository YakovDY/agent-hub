import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EventEnvelope } from "@agent-hub/contract";
import { HealthState } from "@agent-hub/core/internal/domain/health";
import { Membership } from "@agent-hub/core/internal/domain/membership";
import { Metrics } from "@agent-hub/core/internal/domain/metrics/index";
import { commitChanges } from "@agent-hub/core/internal/domain/roster-sink";
import { EventBus, type FreshnessSampleEvent } from "@agent-hub/core/internal/events/bus";
import { createLogger } from "@agent-hub/core/internal/log";
import { type Db, openStore } from "@agent-hub/core/internal/store/db";
import { insertProject } from "@agent-hub/core/internal/store/projects";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claudeRoster } from "../../core/test/support/claude-roster.ts";
import { CENSUS_STORAGE_KEY, HookCensus } from "./hook-ingress/census.ts";
import type { HookEventName } from "./hook-ingress/meta.ts";
import { applyAndCommit, HOOK_HEALTH_EVERY_MS, type RosterSink } from "./sink.ts";
import { memoryStorage } from "./storage.ts";

const T0 = Date.parse("2026-12-01T10:00:00.000Z");
const S1 = "11111111-1111-4111-8111-111111111111";

describe("roster sink: hook changes", () => {
  let dir: string;
  let db: Db;
  let sink: RosterSink;
  let censusStorage: ReturnType<typeof memoryStorage>;
  let events: EventEnvelope[];
  let pollSoon: number;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "ah-sink-"));
    db = await openStore({ path: join(dir, "hub.db"), backupDir: dir });
    insertProject(db, {
      id: "prj_A",
      root: { kind: "local", path: "/w/a" },
      name: "a",
      color: "#E5484D",
      paletteIndex: 0,
      createdAt: T0,
      updatedAt: T0,
    });
    const bus = new EventBus({ epoch: "ep_01J9Z3K5V7X8Y9Z0A1B2C3D4E5" });
    events = [];
    bus.subscribe((event) => events.push(event));
    const log = createLogger({ dir: null });
    pollSoon = 0;
    censusStorage = memoryStorage();
    sink = {
      roster: claudeRoster({
        roots: () => [{ projectId: "prj_A", rootPath: "/w/a" }],
        isAlive: () => true,
        hookGraceMs: 1000,
        rosterWindowMs: 48 * 3_600_000,
        membership: new Membership({ realpath: (path) => path }),
        onCommit: (signal, changes) => commitChanges({ db, bus, log }, signal, changes),
      }),
      bus,
      log,
      schedule: (run) => run(),
      report: (
        (state) => (data) =>
          state.apply(data)
      )(new HealthState(bus)),
      census: new HookCensus(censusStorage, log),
      onPollSoon: () => {
        pollSoon += 1;
      },
    };
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function hook(event: HookEventName, atMs: number, extra: Record<string, string> = {}) {
    const meta = { hook_event_name: event, session_id: S1, cwd: "/w/a", ...extra };
    return applyAndCommit(sink, {
      kind: "hook",
      event,
      meta,
      fields: Object.keys(meta),
      pid: 4242,
      at: { wall: T0 + atMs, mono: 1000 + atMs },
    });
  }

  const healthEvents = () =>
    events
      .filter((e) => e.type === "health.updated")
      .map((e) => (e.data as { health: { lastHookAt: string | null } }).health.lastHookAt);

  it("publishes lastHookAt for the first hook, then once it is a minute newer", () => {
    hook("SessionStart", 0);
    hook("UserPromptSubmit", 30_000, { prompt_id: "p" });
    hook("Notification", HOOK_HEALTH_EVERY_MS - 1, { notification_type: "x" });
    expect(healthEvents()).toEqual([new Date(T0).toISOString()]);
    hook("Notification", HOOK_HEALTH_EVERY_MS, { notification_type: "x" });
    expect(healthEvents()).toEqual([
      new Date(T0).toISOString(),
      new Date(T0 + HOOK_HEALTH_EVERY_MS).toISOString(),
    ]);
  });

  it("writes the session through, feeds the census and asks the poller for a poll", () => {
    hook("SessionStart", 0, { source: "startup" });
    hook("PermissionRequest", 10);
    expect(pollSoon).toBe(1);
    const row = db.prepare("SELECT state, waiting_for, last_hook_at FROM sessions").get();
    expect(row).toEqual({
      state: "waiting",
      waiting_for: "permission_prompt",
      last_hook_at: T0 + 10,
    });
    const stored = (censusStorage.get(CENSUS_STORAGE_KEY) ?? {}) as {
      v: number;
      events: Record<string, Record<string, unknown>>;
    };
    expect(stored.v).toBe(2);
    expect(Object.keys(stored.events.PermissionRequest)).toEqual([
      "cwd",
      "hook_event_name",
      "session_id",
    ]);
    expect(Object.keys(stored.events.SessionStart)).toEqual([
      "cwd",
      "hook_event_name",
      "session_id",
      "source",
    ]);
    expect(events.map((e) => e.type)).toEqual([
      "session.added",
      "health.updated",
      "session.updated",
    ]);
  });

  it("logs a failing poll request by name and still returns the changes", () => {
    const lines: string[] = [];
    sink.log = createLogger({ dir: null, stderr: (l) => lines.push(l) });
    sink.onPollSoon = () => {
      throw new Error("boom /secret");
    };
    hook("SessionStart", 0);
    expect(hook("Notification", 10, { notification_type: "idle_prompt" }).length).toBeGreaterThan(
      0,
    );
    expect(lines.join("")).toContain("poll_soon_failed");
    expect(lines.join("")).not.toContain("secret");
  });
});

describe("roster sink: metrics (origins and waits)", () => {
  let dir: string;
  let db: Db;
  let sink: RosterSink;
  let samples: FreshnessSampleEvent[];
  let metrics: Metrics;
  const clock = { now: T0 };

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "ah-sink-metrics-"));
    db = await openStore({ path: join(dir, "hub.db"), backupDir: dir });
    insertProject(db, {
      id: "prj_A",
      root: { kind: "local", path: "/w/a" },
      name: "a",
      color: "#E5484D",
      paletteIndex: 0,
      createdAt: T0,
      updatedAt: T0,
    });
    const log = createLogger({ dir: null });
    metrics = new Metrics({ db, log });
    samples = [];
    clock.now = T0;
    const bus = new EventBus({
      epoch: "ep_01J9Z3K5V7X8Y9Z0A1B2C3D4E5",
      now: () => clock.now,
      onSample: (sample) => samples.push(sample),
    });
    // One connected client.
    bus.subscribe(() => {});
    bus.onControl(() => {});
    sink = {
      roster: claudeRoster({
        roots: () => [{ projectId: "prj_A", rootPath: "/w/a" }],
        isAlive: () => true,
        hookGraceMs: 1000,
        rosterWindowMs: 48 * 3_600_000,
        membership: new Membership({ realpath: (path) => path }),
        onCommit: (signal, changes) => commitChanges({ db, bus, log, metrics }, signal, changes),
      }),
      bus,
      log,
      metrics,
      schedule: (run) => run(),
      report: (
        (state) => (data) =>
          state.apply(data)
      )(new HealthState(bus)),
    };
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function hook(event: HookEventName, atMs: number, extra: Record<string, string> = {}) {
    const meta = { hook_event_name: event, session_id: S1, cwd: "/w/a", ...extra };
    clock.now = T0 + atMs + 3;
    return applyAndCommit(sink, {
      kind: "hook",
      event,
      meta,
      fields: Object.keys(meta),
      pid: 4242,
      at: { wall: T0 + atMs, mono: 1000 + atMs },
    });
  }

  function poll(startMs: number, previousMs: number | null, status: string, waitingFor?: string) {
    clock.now = T0 + startMs + 120;
    return applyAndCommit(sink, {
      kind: "poll",
      rows: [
        {
          pid: 4242,
          cwd: "/w/a",
          kind: "interactive",
          startedAt: T0 - 60_000,
          sessionId: S1,
          status,
          ...(waitingFor ? { waitingFor } : {}),
        },
      ],
      startedAt: { wall: T0 + startMs, mono: 1000 + startMs },
      endedAt: { wall: T0 + startMs + 110, mono: 1110 + startMs },
      previousStartedAt:
        previousMs === null ? null : { wall: T0 + previousMs, mono: 1000 + previousMs },
    });
  }

  const waits = () =>
    db
      .prepare(
        "SELECT started_at, ended_at, origin, detail, censored FROM metric_events WHERE name = 'session.wait'",
      )
      .all();

  it("FB-74: a main-agent Stop sends one turn.ended; SubagentStop and unknown sessions none", () => {
    const turns: Array<[string, unknown]> = [];
    sink.turn = (ev, data) => turns.push([ev, data]);
    hook("SessionStart", 0);
    hook("Stop", 100);
    hook("SubagentStop", 200);
    expect(turns).toEqual([
      ["turn.ended", { sessionId: S1, at: new Date(T0 + 100).toISOString(), mark: false }],
    ]);
  });

  it("a prompt hook of a session the roster does not know sends no turn", () => {
    const turns: string[] = [];
    sink.turn = (ev) => turns.push(ev);
    sink.roster = claudeRoster({
      roots: () => [{ projectId: "prj_A", rootPath: "/w/a" }],
      isAlive: () => false,
      hookGraceMs: 1000,
      rosterWindowMs: 48 * 3_600_000,
      membership: new Membership({ realpath: (path) => path }),
      onCommit: (signal, changes) =>
        commitChanges({ db, bus: sink.bus, log: sink.log, metrics }, signal, changes),
    });
    const meta = { hook_event_name: "UserPromptSubmit", session_id: S1, cwd: "/w/a" };
    const changes = applyAndCommit(sink, {
      kind: "hook",
      event: "UserPromptSubmit",
      meta,
      fields: Object.keys(meta),
      pid: 4242,
      at: { wall: T0, mono: 1000 },
      promptSha256: "a".repeat(64),
    });
    expect(changes.some((c) => c.kind === "hookSeen")).toBe(true);
    expect(sink.roster.entry(S1)).toBeUndefined();
    expect(turns).toEqual([]);
  });

  it("sends a turn for each prompt and Stop, none for a task notification (FB-54)", () => {
    const turns: Array<[string, unknown]> = [];
    sink.turn = (ev, data) => turns.push([ev, data]);
    const prompt = (atMs: number, sha: string, notification = false) => {
      const meta = { hook_event_name: "UserPromptSubmit" as const, session_id: S1, cwd: "/w/a" };
      applyAndCommit(sink, {
        kind: "hook",
        event: "UserPromptSubmit",
        meta,
        fields: Object.keys(meta),
        pid: 4242,
        at: { wall: T0 + atMs, mono: 1000 + atMs },
        promptSha256: sha.repeat(64),
        ...(notification ? { background: { notification: true } } : {}),
      });
    };
    const at = (ms: number) => new Date(T0 + ms).toISOString();
    hook("SessionStart", 0);
    prompt(10, "a");
    prompt(10, "b");
    hook("Stop", 11);
    prompt(20, "c", true);
    expect(turns).toEqual([
      ["turn.started", { sessionId: S1, at: at(10), promptHash: "a".repeat(64) }],
      ["turn.started", { sessionId: S1, at: at(10), promptHash: "b".repeat(64) }],
      ["turn.ended", { sessionId: S1, at: at(11), mark: false }],
    ]);
  });

  it("hook changes count from the ingress receive time", () => {
    hook("SessionStart", 0);
    expect(samples.map((s) => [s.eventType, s.source, s.leftAt - s.sourceAt])).toEqual([
      ["session.added", "hook:SessionStart", 3],
      ["health.updated", "hook:SessionStart", 3],
    ]);
  });

  it("poll changes count from the previous poll's start, and a poll-detected wait starts there", () => {
    poll(0, null, "busy");
    poll(4000, 0, "waiting", "inputNeeded");
    const waitSample = samples.at(-1);
    expect(waitSample).toMatchObject({ source: "poll", sourceAt: T0, leftAt: T0 + 4120 });
    poll(8000, 4000, "busy");
    expect(waits()).toEqual([
      {
        started_at: T0,
        ended_at: T0 + 4000,
        origin: "poll",
        detail: "input_needed",
        censored: 0,
      },
    ]);
  });

  it("a hook wait opens and closes with hook receive times; idle after Stop is none", () => {
    hook("SessionStart", 0);
    hook("UserPromptSubmit", 10, { prompt_id: "p1" });
    hook("PermissionRequest", 20, { tool_name: "Bash" });
    hook("PostToolUse", 3020, { tool_name: "Bash", tool_use_id: "t1" });
    hook("Stop", 4000, { prompt_id: "p1" });
    expect(waits()).toEqual([
      {
        started_at: T0 + 20,
        ended_at: T0 + 3020,
        origin: "hook:PermissionRequest",
        detail: "permission_prompt",
        censored: 0,
      },
    ]);
  });

  it("during a reconcile, poll changes count from its start and a leaving wait is censored at its end", () => {
    hook("SessionStart", 0);
    hook("PermissionRequest", 20, { tool_name: "Bash" });
    const started = { wall: T0 + 60_000, mono: 61_000 };
    sink.bus.hold();
    metrics.beginReconcile("wake", started);
    poll(60_050, 20, "idle");
    expect(waits()).toEqual([expect.objectContaining({ ended_at: null })]);
    metrics.closeWaits(
      "wake",
      T0 + 60_300,
      (sid) => sink.roster.entry(sid)?.record.state === "waiting",
    );
    metrics.finishReconcile("wake", started, { wall: T0 + 60_400, mono: 61_400 });
    clock.now = T0 + 60_400;
    const before = samples.length;
    sink.bus.release("reconcile");
    expect(samples.slice(before)).toEqual([
      {
        eventType: "session.updated",
        source: "reconcile",
        leftAt: T0 + 60_400,
        sourceAt: T0 + 60_000,
      },
    ]);
    expect(waits()).toEqual([
      expect.objectContaining({ started_at: T0 + 20, ended_at: T0 + 60_300, censored: 1 }),
    ]);
  });
});
