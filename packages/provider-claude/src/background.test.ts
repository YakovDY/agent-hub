/**
 * FB-54: the per-session background set. The ingress derives bounded fields (no command, output
 * path or prompt text), the roster keeps the set in memory, `waiting_background` follows an idle
 * session with a non-empty set, and a task-notification turn is not a user prompt.
 */
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Session } from "@agent-hub/contract";
import { Membership } from "@agent-hub/core/internal/domain/membership";
import { EventBus } from "@agent-hub/core/internal/events/bus";
import { createLogger } from "@agent-hub/core/internal/log";
import { openStore } from "@agent-hub/core/internal/store/db";
import { insertProject } from "@agent-hub/core/internal/store/projects";
import { describe, expect, it } from "vitest";
import { claudeRoster } from "../../core/test/support/claude-roster.ts";
import { buildHookIngress } from "./hook-ingress/ingress.ts";
import {
  BACKGROUND_LIMITS,
  backgroundFieldsOf,
  type HookEventName,
  type HookMeta,
  MONITOR_DEFAULT_TIMEOUT_MS,
} from "./hook-ingress/meta.ts";
import { BACKGROUND_GRACE_MS } from "./sessions.ts";
import type { HookSignal } from "./signals.ts";
import { applyAndCommit, type RosterSink } from "./sink.ts";

const T0 = Date.parse("2026-12-12T10:00:00.000Z");
const S1 = "11111111-1111-4111-8111-111111111111";
const TOKEN = "dGVzdHRva2VudGVzdHRva2VudGVzdHRva2VudGVzdHQ";

const notification = (id: string, status?: string, extra = "") =>
  `<task-notification>\n<task-id>${id}</task-id>\n<output-file>/secret/path/${id}.output</output-file>\n${
    status ? `<status>${status}</status>\n` : ""
  }<summary>done ${extra}</summary>\n</task-notification>`;

const stop = (tasks: unknown[], crons: unknown[] = []) => ({
  hook_event_name: "Stop",
  background_tasks: tasks,
  session_crons: crons,
});

describe("FB-54 ingress fields", () => {
  it("derives the bounded set and never keeps a command, an output path or the prompt", () => {
    const secret = "SECRET-COMMAND-TEXT";
    const snapshot = backgroundFieldsOf(
      stop(
        [
          { id: "b1", type: "shell", status: "running", description: "Feed", command: secret },
          { id: "bad id!", type: "shell", description: "dropped" },
          { id: "sub1", type: "subagent", description: "an agent" },
        ],
        [{ id: "c1", schedule: "3 16 * * *", recurring: false, loop: true, prompt: "check CI" }],
      ),
    );
    expect(snapshot?.snapshot).toEqual([
      { id: "b1", type: "shell", description: "Feed" },
      { id: "c1", type: "wakeup", description: "check CI", recurring: false },
    ]);
    const started = backgroundFieldsOf({
      hook_event_name: "PostToolUse",
      tool_name: "Bash",
      tool_input: { command: secret, description: "Run it", run_in_background: true },
      tool_response: { backgroundTaskId: "b2", backgroundOutputPath: "/secret/out/b2.output" },
    });
    expect(started).toEqual({ started: { id: "b2", type: "shell", description: "Run it" } });
    const ended = backgroundFieldsOf({
      hook_event_name: "UserPromptSubmit",
      prompt: notification("b2", "completed", secret),
    });
    expect(ended).toEqual({ notification: true, ended: "b2" });
    for (const value of [snapshot, started, ended]) {
      const text = JSON.stringify(value);
      expect(text).not.toContain(secret);
      expect(text).not.toContain("/secret/");
    }
  });

  it("keeps a Monitor event notification (no status) as a notification that ends nothing", () => {
    expect(
      backgroundFieldsOf({
        hook_event_name: "UserPromptSubmit",
        prompt: notification("m1", undefined),
      }),
    ).toEqual({ notification: true });
    expect(
      backgroundFieldsOf({
        hook_event_name: "UserPromptSubmit",
        prompt: "hello <task-notification>",
      }),
    ).toBeNull();
  });

  it("reads TaskStop, Monitor, ScheduleWakeup and CronCreate", () => {
    expect(
      backgroundFieldsOf({
        hook_event_name: "PostToolUse",
        tool_name: "TaskStop",
        tool_input: { task_id: "b1" },
        tool_response: { task_id: "b1", command: "x" },
      }),
    ).toEqual({ stopped: "b1" });
    expect(
      backgroundFieldsOf({
        hook_event_name: "PostToolUse",
        tool_name: "Monitor",
        tool_input: { description: "Ticks", command: "x" },
        tool_response: { taskId: "m1" },
      }),
    ).toEqual({
      started: {
        id: "m1",
        type: "monitor",
        description: "Ticks",
        timeoutMs: MONITOR_DEFAULT_TIMEOUT_MS,
      },
    });
    expect(
      backgroundFieldsOf({
        hook_event_name: "PostToolUse",
        tool_name: "ScheduleWakeup",
        tool_use_id: "toolu_1",
        tool_input: { reason: "later", prompt: "do the thing" },
        tool_response: { scheduledFor: 1797084180000 },
      }),
    ).toEqual({
      started: { id: "wake:toolu_1", type: "wakeup", description: "later", wakeAt: 1797084180000 },
    });
    expect(
      backgroundFieldsOf({
        hook_event_name: "PostToolUse",
        tool_name: "CronCreate",
        tool_input: { prompt: "cron probe" },
        tool_response: { id: "1cbd14eb", recurring: true, nextFireAt: 1797084521034.142 },
      }),
    ).toEqual({
      started: {
        id: "1cbd14eb",
        type: "wakeup",
        description: "cron probe",
        recurring: true,
        wakeAt: 1797084521034,
      },
    });
  });

  it("bounds ids, descriptions and the item count", () => {
    const long = "x".repeat(500);
    const many = Array.from({ length: 80 }, (_, i) => ({
      id: `t${i}`,
      type: "shell",
      description: long,
    }));
    const out = backgroundFieldsOf({
      ...stop([...many, { id: "a".repeat(129), type: "shell", description: "long id" }]),
    });
    expect(out?.snapshot).toHaveLength(BACKGROUND_LIMITS.items);
    expect(
      out?.snapshot?.every((i) => i.description.length === BACKGROUND_LIMITS.description),
    ).toBe(true);
    expect(out?.snapshot?.some((i) => i.id.length > BACKGROUND_LIMITS.id)).toBe(false);
  });

  it("through the ingress: nothing but the whitelist reaches the signal, logs, the recorder or the store", async () => {
    const secret = "SECRET-COMMAND-TEXT";
    const dir = mkdtempSync(join(tmpdir(), "ah-bg-"));
    const db = await openStore({ path: join(dir, "hub.db"), backupDir: dir });
    insertProject(db, {
      id: "prj_A",
      root: { kind: "local", path: "/w/a" },
      name: "a",
      color: "#E5484D",
      paletteIndex: 0,
      createdAt: T0,
      updatedAt: T0,
    });
    const lines: string[] = [];
    const log = createLogger({ dir: null, mirrorToStderr: true, stderr: (l) => lines.push(l) });
    const bus = new EventBus({ epoch: "ep_01J9Z3K5V7X8Y9Z0A1B2C3D4E5" });
    const events: unknown[] = [];
    bus.subscribe((event) => events.push(event));
    const sink: RosterSink = {
      roster: claudeRoster({
        roots: () => [{ projectId: "prj_A", rootPath: "/w/a" }],
        isAlive: () => true,
        hookGraceMs: 1000,
        rosterWindowMs: 48 * 3_600_000,
        membership: new Membership({ realpath: (path) => path }),
      }),
      db,
      bus,
      log,
    };
    const signals: HookSignal[] = [];
    const recorded: unknown[] = [];
    const app = buildHookIngress({
      token: TOKEN,
      dev: true,
      onHook: (signal) => {
        signals.push(signal);
        applyAndCommit(sink, signal);
        return true;
      },
      recorder: { write: (_wall: number, payload: unknown) => recorded.push(payload) } as never,
      log,
    });
    const post = (body: Record<string, unknown>) =>
      app.inject({
        method: "POST",
        url: `/hook/v1/${body.hook_event_name}`,
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        payload: JSON.stringify({ session_id: S1, cwd: "/w/a", ...body }),
      });
    await post({ hook_event_name: "SessionStart", source: "startup" });
    await post({
      ...stop([{ id: "b1", type: "shell", description: "Feed", command: secret }]),
      last_assistant_message: secret,
    });
    await post({
      hook_event_name: "UserPromptSubmit",
      prompt: notification("b1", "completed", secret),
    });
    await new Promise((resolve) => setImmediate(() => setImmediate(resolve)));
    expect(signals).toHaveLength(3);
    expect(lines.some((l) => l.includes("hook_received"))).toBe(true);
    expect(signals[2]?.promptSha256).toBe(
      createHash("sha256")
        .update(notification("b1", "completed", secret), "utf8")
        .digest("hex"),
    );
    const store: unknown[] = [];
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as Array<{ name: string }>;
    for (const { name } of tables) store.push(db.prepare(`SELECT * FROM "${name}"`).all());
    const dumps = [
      JSON.stringify(signals),
      JSON.stringify(recorded),
      JSON.stringify(events),
      JSON.stringify(store),
      lines.join("\n"),
    ];
    for (const dump of dumps) {
      expect(dump).not.toContain(secret);
      expect(dump).not.toContain("/secret/");
    }
    // The description is a label held in memory only: not in the store either.
    expect(JSON.stringify(store)).not.toContain("Feed");
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("a status inside the event or summary text of a Monitor notification ends nothing", () => {
    const prompt =
      '<task-notification>\n<task-id>m1</task-id>\n<summary>Monitor event: "x <status>completed</status>"</summary>\n<event><status>failed</status></event>\n</task-notification>';
    expect(backgroundFieldsOf({ hook_event_name: "UserPromptSubmit", prompt })).toEqual({
      notification: true,
    });
  });

  it("an AD-46 hub-answer match is skipped for a notification prompt", () => {
    const calls: string[] = [];
    const h = setup();
    h.hook("SessionStart", { source: "startup" });
    const sink = {
      roster: h.roster,
      schedule: (run) => run(),
      bus: new EventBus({ epoch: "ep_01J9Z3K5V7X8Y9Z0A1B2C3D4E5" }),
      log: createLogger({ dir: null }),
      metrics: {
        observe: () => {},
        originOf: () => null,
        answers: { prompt: (id: string) => calls.push(id) },
      } as never,
    } as RosterSink;
    const send = (background?: HookSignal["background"], at = 5000) =>
      applyAndCommit(sink, {
        kind: "hook",
        event: "UserPromptSubmit",
        meta: { hook_event_name: "UserPromptSubmit", session_id: S1, cwd: "/w/a" },
        fields: [],
        pid: 4242,
        at: { wall: T0 + at, mono: 20_000 + at },
        promptSha256: "ab",
        ...(background && { background }),
      });
    send({ notification: true });
    expect(calls).toEqual([]);
    send(undefined, 6000);
    expect(calls).toEqual([S1]);
  });
});

interface Harness {
  hook(event: HookEventName, meta?: Partial<HookMeta>, extra?: Partial<HookSignal>): void;
  advance(ms: number): void;
  wire(): Session;
  background(): Parameters<typeof JSON.stringify>[0];
  roster: ReturnType<typeof claudeRoster>;
  clock: { wall: number; mono: number };
}

function setup(): Harness {
  const roster = claudeRoster({
    roots: () => [{ projectId: "prj_A", rootPath: "/w/a" }],
    isAlive: () => true,
    hookGraceMs: 1000,
    rosterWindowMs: 48 * 3_600_000,
    hasOpenQuestion: () => false,
    membership: new Membership({ realpath: (path) => path }),
  });
  const clock = { wall: T0, mono: 10_000 };
  const advance = (ms: number) => {
    clock.wall += ms;
    clock.mono += ms;
  };
  return {
    roster,
    clock,
    advance,
    hook(event, meta = {}, extra = {}) {
      const full: HookMeta = { hook_event_name: event, session_id: S1, cwd: "/w/a", ...meta };
      roster.apply({
        kind: "hook",
        event,
        meta: full,
        fields: Object.keys(full),
        pid: 4242,
        at: { wall: clock.wall, mono: clock.mono },
        ...extra,
      });
      advance(1000);
    },
    wire() {
      const session = roster.wireSession(S1);
      if (!session) throw new Error("no session");
      return session;
    },
    background() {
      return [...(roster.entry(S1)?.background.keys() ?? [])];
    },
  };
}

const iso = (ms: number) => new Date(ms).toISOString();

describe("FB-54 roster", () => {
  it("shell task: idle + non-empty set is waiting_background; the notification turn ends it", () => {
    const h = setup();
    h.hook("SessionStart", { source: "startup" });
    h.hook("UserPromptSubmit", { prompt_id: "p1" });
    const startedAt = h.clock.wall;
    h.hook(
      "PostToolUse",
      { tool_name: "Bash", tool_use_id: "t1", prompt_id: "p1" },
      { background: { started: { id: "b1", type: "shell", description: "Feed generation" } } },
    );
    h.hook(
      "Stop",
      { prompt_id: "p1" },
      { background: { snapshot: [{ id: "b1", type: "shell", description: "Feed generation" }] } },
    );
    let wire = h.wire();
    expect(wire.state).toBe("idle");
    expect(wire.activity.kind).toBe("waiting_background");
    expect(wire.backgroundTasks).toEqual([
      {
        id: "b1",
        kind: "shell",
        description: "Feed generation",
        since: iso(startedAt),
        wakeAt: null,
      },
    ]);
    // The notification turn: not a user prompt, still moves the session to working.
    h.hook(
      "UserPromptSubmit",
      { prompt_id: "p2" },
      { promptSha256: "00", background: { notification: true, ended: "b1" } },
    );
    wire = h.wire();
    expect(wire.state).toBe("working");
    expect(wire.backgroundTasks ?? []).toEqual([]);
    h.hook("Stop", { prompt_id: "p2" }, { background: { snapshot: [] } });
    wire = h.wire();
    expect(wire.state).toBe("idle");
    expect(wire.activity.kind).toBe("idle");
    expect(wire.backgroundTasks ?? []).toEqual([]);
  });

  it("a Monitor event notification keeps the task; TaskStop removes it; SessionEnd clears all", () => {
    const h = setup();
    h.hook("SessionStart", { source: "startup" });
    h.hook("UserPromptSubmit", { prompt_id: "p1" });
    h.hook(
      "PostToolUse",
      { tool_name: "Monitor", tool_use_id: "t1", prompt_id: "p1" },
      { background: { started: { id: "m1", type: "monitor", description: "Ticks" } } },
    );
    h.hook(
      "PostToolUse",
      { tool_name: "Bash", tool_use_id: "t2", prompt_id: "p1" },
      { background: { started: { id: "b1", type: "shell", description: "Job" } } },
    );
    h.hook("UserPromptSubmit", { prompt_id: "p2" }, { background: { notification: true } });
    expect(h.background()).toEqual(["m1", "b1"]);
    h.hook(
      "PostToolUse",
      { tool_name: "TaskStop", tool_use_id: "t3", prompt_id: "p2" },
      { background: { stopped: "b1" } },
    );
    expect(h.background()).toEqual(["m1"]);
    h.hook("SessionEnd", { reason: "other" });
    expect(h.background()).toEqual([]);
    expect(h.wire().backgroundTasks ?? []).toEqual([]);
  });

  it("a scheduled wake: the Stop cron takes the wake time of the ScheduleWakeup; no tasks needed", () => {
    const h = setup();
    h.hook("SessionStart", { source: "startup" });
    h.hook("UserPromptSubmit", { prompt_id: "p1" });
    const wakeAt = h.clock.wall + 60_000;
    h.hook(
      "PostToolUse",
      { tool_name: "ScheduleWakeup", tool_use_id: "t1", prompt_id: "p1" },
      {
        background: {
          started: { id: "wake:t1", type: "wakeup", description: "later", wakeAt },
        },
      },
    );
    h.hook(
      "Stop",
      { prompt_id: "p1" },
      {
        background: {
          snapshot: [{ id: "c1", type: "wakeup", description: "check CI", recurring: false }],
        },
      },
    );
    const wire = h.wire();
    expect(wire.activity.kind).toBe("waiting_background");
    expect(wire.backgroundTasks).toHaveLength(1);
    expect(wire.backgroundTasks?.[0]).toMatchObject({
      id: "c1",
      kind: "wakeup",
      description: "check CI",
      wakeAt: iso(wakeAt),
    });
  });

  it("a subagent's Stop never touches the main set", () => {
    const h = setup();
    h.hook("SessionStart", { source: "startup" });
    h.hook("UserPromptSubmit", { prompt_id: "p1" });
    h.hook(
      "PostToolUse",
      { tool_name: "Bash", tool_use_id: "t1", prompt_id: "p1" },
      { background: { started: { id: "b1", type: "shell", description: "Job" } } },
    );
    h.hook("SubagentStop", { agent_id: "a1" }, { background: { snapshot: [] } });
    h.hook("Stop", { agent_id: "a1" }, { background: { snapshot: [] } });
    expect(h.background()).toEqual(["b1"]);
  });

  it("a notification turn does not count as the first prompt (FB-34 ghost rule)", () => {
    const h = setup();
    h.hook("SessionStart", { source: "startup" });
    const record = () => h.roster.entry(S1)?.record;
    expect(record()?.prompted).toBe(false);
    h.hook("UserPromptSubmit", { prompt_id: "p1" }, { background: { notification: true } });
    expect(record()?.prompted).toBe(false);
    h.hook("UserPromptSubmit", { prompt_id: "p2" });
    expect(record()?.prompted).toBe(true);
  });

  it("a new process (H1) and an old wake start clean; a past wakeAt is dropped on Stop", () => {
    const h = setup();
    h.hook("SessionStart", { source: "startup" });
    h.hook("UserPromptSubmit", { prompt_id: "p1" });
    h.hook(
      "PostToolUse",
      { tool_name: "Bash", tool_use_id: "t1", prompt_id: "p1" },
      { background: { started: { id: "b1", type: "shell", description: "Job" } } },
    );
    const entry = h.roster.entry(S1);
    if (!entry) throw new Error("no entry");
    entry.record.live = false;
    h.hook("SessionStart", { source: "resume" });
    expect(h.background()).toEqual([]);
    // A recurring cron's time never moves: once past it is shown without a time.
    h.hook("UserPromptSubmit", { prompt_id: "p2" });
    const soon = h.clock.wall + 1500;
    h.hook(
      "PostToolUse",
      { tool_name: "CronCreate", tool_use_id: "t2", prompt_id: "p2" },
      {
        background: {
          started: { id: "c1", type: "wakeup", description: "tick", recurring: true, wakeAt: soon },
        },
      },
    );
    const cron = { id: "c1", type: "wakeup", description: "tick", recurring: true };
    h.hook("Stop", { prompt_id: "p2" }, { background: { snapshot: [cron] } });
    expect(h.wire().backgroundTasks?.[0]?.wakeAt).toBe(iso(soon));
    h.advance(5000);
    h.hook("Stop", { prompt_id: "p2" }, { background: { snapshot: [cron] } });
    expect(h.wire().backgroundTasks?.[0]?.wakeAt).toBeNull();
  });

  it("a ScheduleWakeup time goes to the one-shot cron, not to a recurring one listed first", () => {
    const h = setup();
    h.hook("SessionStart", { source: "startup" });
    h.hook("UserPromptSubmit", { prompt_id: "p1" });
    const wakeAt = h.clock.wall + 600_000;
    h.hook(
      "PostToolUse",
      { tool_name: "ScheduleWakeup", tool_use_id: "t1", prompt_id: "p1" },
      { background: { started: { id: "wake:t1", type: "wakeup", description: "w", wakeAt } } },
    );
    h.hook(
      "Stop",
      { prompt_id: "p1" },
      {
        background: {
          snapshot: [
            { id: "rec", type: "wakeup", description: "every", recurring: true },
            { id: "one", type: "wakeup", description: "once", recurring: false },
          ],
        },
      },
    );
    const tasks = h.wire().backgroundTasks ?? [];
    expect(tasks.find((t) => t.id === "rec")?.wakeAt).toBeNull();
    expect(tasks.find((t) => t.id === "one")?.wakeAt).toBe(iso(wakeAt));
  });
});

describe("FB-80 monitor expiry", () => {
  const monitor = (timeoutMs?: number) => ({
    background: {
      started: {
        id: "m1",
        type: "monitor",
        description: "Ticks",
        ...(timeoutMs !== undefined && { timeoutMs }),
      },
    },
  });
  const probe = (h: Harness) =>
    h.roster.apply({
      kind: "probe",
      alive: new Map(),
      at: { wall: h.clock.wall, mono: h.clock.mono },
    });
  const startMonitor = (h: Harness, timeoutMs?: number) => {
    h.hook("SessionStart", { source: "startup" });
    h.hook("UserPromptSubmit", { prompt_id: "p1" });
    h.hook(
      "PostToolUse",
      { tool_name: "Monitor", tool_use_id: "t1", prompt_id: "p1" },
      monitor(timeoutMs),
    );
    h.hook(
      "Stop",
      { prompt_id: "p1" },
      { background: { snapshot: [{ id: "m1", type: "monitor", description: "Ticks" }] } },
    );
  };

  it("reads the timeout: response, input, default; a persistent monitor has none", () => {
    const read = (input: object, response: object) =>
      backgroundFieldsOf({
        hook_event_name: "PostToolUse",
        tool_name: "Monitor",
        tool_input: input,
        tool_response: { taskId: "m1", ...response },
      })?.started?.timeoutMs;
    expect(read({ timeout_ms: 1000 }, { timeoutMs: 2000 })).toBe(2000);
    expect(read({ timeout_ms: 1000 }, {})).toBe(1000);
    expect(read({}, {})).toBe(MONITOR_DEFAULT_TIMEOUT_MS);
    expect(read({ timeout_ms: 1000 }, { persistent: true })).toBeUndefined();
  });

  it("a monitor expires at its timeout plus the grace and the session goes idle", () => {
    const h = setup();
    startMonitor(h, 600_000);
    expect(h.wire().activity.kind).toBe("waiting_background");
    h.advance(600_000);
    probe(h);
    expect(h.background()).toEqual(["m1"]); // inside the grace
    h.advance(BACKGROUND_GRACE_MS);
    const changes = probe(h);
    expect(h.background()).toEqual([]);
    expect(h.wire().activity.kind).toBe("idle");
    expect(changes.some((c) => c.kind === "session" && c.event === "updated")).toBe(true);
  });

  it("a persistent monitor never expires", () => {
    const h = setup();
    startMonitor(h);
    h.advance(10 * 3_600_000);
    probe(h);
    expect(h.background()).toEqual(["m1"]);
    expect(h.wire().activity.kind).toBe("waiting_background");
  });

  it("a Stop snapshot listing the monitor keeps it, and its endsAt, until then", () => {
    const h = setup();
    startMonitor(h, 300_000);
    h.advance(100_000);
    h.hook(
      "Stop",
      { prompt_id: "p2" },
      { background: { snapshot: [{ id: "m1", type: "monitor", description: "Ticks" }] } },
    );
    expect(h.background()).toEqual(["m1"]);
    h.advance(300_000);
    probe(h);
    expect(h.background()).toEqual([]);
  });

  it("a final notification still removes it at once", () => {
    const h = setup();
    startMonitor(h, 600_000);
    h.hook(
      "UserPromptSubmit",
      { prompt_id: "p2" },
      { promptSha256: "00", background: { notification: true, ended: "m1" } },
    );
    expect(h.background()).toEqual([]);
  });
});
