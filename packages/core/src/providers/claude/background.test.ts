/**
 * FB-54: the per-session background set. The ingress derives bounded fields (no command, output
 * path or prompt text), the roster keeps the set in memory, `waiting_background` follows an idle
 * session with a non-empty set, and a task-notification turn is not a user prompt.
 */
import { createHash } from "node:crypto";
import type { Session } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import { claudeRoster } from "../../../test/support/claude-roster.ts";
import { Membership } from "../../domain/membership.ts";
import { createLogger } from "../../log.ts";
import { buildHookIngress } from "./hook-ingress/ingress.ts";
import {
  BACKGROUND_LIMITS,
  backgroundFieldsOf,
  type HookEventName,
  type HookMeta,
} from "./hook-ingress/meta.ts";
import type { HookSignal } from "./signals.ts";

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
    ).toEqual({ started: { id: "m1", type: "monitor", description: "Ticks" } });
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

  it("through the ingress: nothing but the whitelist reaches the signal, logs or the recorder", async () => {
    const secret = "SECRET-COMMAND-TEXT";
    const signals: HookSignal[] = [];
    const lines: string[] = [];
    const recorded: unknown[] = [];
    const app = buildHookIngress({
      token: TOKEN,
      onHook: (signal) => {
        signals.push(signal);
        return true;
      },
      recorder: { write: (_wall: number, payload: unknown) => recorded.push(payload) } as never,
      log: createLogger({ dir: null, mirrorToStderr: true, stderr: (l) => lines.push(l) }),
    });
    const post = (body: Record<string, unknown>) =>
      app.inject({
        method: "POST",
        url: `/hook/v1/${body.hook_event_name}`,
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        payload: JSON.stringify({ session_id: S1, cwd: "/w/a", ...body }),
      });
    await post({
      ...stop([{ id: "b1", type: "shell", description: "Feed", command: secret }]),
      last_assistant_message: secret,
    });
    await post({
      hook_event_name: "UserPromptSubmit",
      prompt: notification("b1", "completed", secret),
    });
    await new Promise((resolve) => setImmediate(() => setImmediate(resolve)));
    expect(signals).toHaveLength(2);
    expect(signals[1]?.promptSha256).toBe(
      createHash("sha256")
        .update(notification("b1", "completed", secret), "utf8")
        .digest("hex"),
    );
    for (const dump of [JSON.stringify(signals), JSON.stringify(recorded), lines.join("\n")]) {
      expect(dump).not.toContain(secret);
      expect(dump).not.toContain("/secret/");
    }
    await app.close();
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
});
