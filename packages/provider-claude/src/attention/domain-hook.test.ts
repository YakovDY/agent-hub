/**
 * The attention domain's hook producer (E03 story 2): holding, matching (both orders, duplicates,
 * subagents), the answered-elsewhere signals of AD-53, the close rule, poll-only requests and
 * `answerAt`. The held connections are the real `HeldHooks`; the roster is a stub.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AttentionSummary,
  ErrorCodes,
  type EventEnvelope,
  type Session,
} from "@agent-hub/contract";
import { AnswerLedger } from "@agent-hub/core/internal/domain/metrics/answers";
import { EventBus } from "@agent-hub/core/internal/events/bus";
import { createLogger } from "@agent-hub/core/internal/log";
import { type Db, openStore } from "@agent-hub/core/internal/store/db";
import { insertDevice } from "@agent-hub/core/internal/store/devices";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApprovalResponder } from "../control/approval-responder.ts";
import { HeldHooks } from "../hook-ingress/held.ts";
import type { PermissionContent } from "../hook-ingress/ingress.ts";
import type { HookEventName, HookMeta } from "../hook-ingress/meta.ts";
import type { ClaudeEntry as RosterEntry } from "../sessions.ts";
import type { HookSignal, PollSignal } from "../signals.ts";
import { type AnswerOutcome, AttentionDomain } from "./domain.ts";

const S = "s1";
const SUGGESTION = { type: "setMode", mode: "acceptEdits", destination: "session" };
const LOCAL = { type: "addRules", destination: "localSettings", rules: [], behavior: "allow" };
const INPUT = { command: "touch secret-file.txt" };
const SHA = "a".repeat(64);

interface Rec {
  projectId: string;
  holder: string;
  origin: string;
  live: boolean;
  state: string;
}

let dir: string;
let db: Db;
let bus: EventBus;
let events: EventEnvelope[];
let logLines: string[];
let held: HeldHooks;
let domain: AttentionDomain;
let rec: Rec;
let lastStateHookMono: number;
let hookIdle: boolean;
let clock: number;
let pollSoon: ReturnType<typeof vi.fn>;
let ids: number;

function hook(
  event: HookEventName,
  meta: Partial<HookMeta> = {},
  extra: Partial<HookSignal> = {},
): HookSignal {
  return {
    kind: "hook",
    event,
    meta: { hook_event_name: event, session_id: S, ...meta },
    fields: [],
    pid: null,
    at: { wall: clock, mono: clock },
    ...extra,
  };
}

function preToolUse(toolUseId: string, meta: Partial<HookMeta> = {}, sha = SHA): HookSignal {
  return hook(
    "PreToolUse",
    { tool_name: "Bash", tool_use_id: toolUseId, prompt_id: "p1", ...meta },
    { toolInputSha256: sha },
  );
}

function permissionRequest(meta: Partial<HookMeta> = {}, sha = SHA): HookSignal {
  return hook(
    "PermissionRequest",
    { tool_name: "Bash", prompt_id: "p1", ...meta },
    { toolInputSha256: sha },
  );
}

function content(
  suggestions: unknown[] | null = [SUGGESTION],
  toolInput: Record<string, unknown> = INPUT,
): PermissionContent {
  return { toolInput, suggestions, toolInputSha256: SHA };
}

/** The ingress's job: create the hold, then ask the domain. */
function hold(
  signal: HookSignal,
  suggestions: unknown[] | null = [SUGGESTION],
  toolInput: Record<string, unknown> = INPUT,
): { id: string; verdict: "hold" | "release"; body: Promise<string | null> } {
  const created = held.create(() => domain.connectionClosed(created.id));
  const verdict = domain.holdPermission(signal, content(suggestions, toolInput), created.id);
  if (verdict === "release") held.release(created.id);
  return { id: created.id, verdict, body: created.promise };
}

function poll(
  status: string,
  waitingFor: string | null = null,
  advance = 5000,
  listed = true,
): PollSignal {
  clock += advance;
  const stamp = { wall: clock, mono: clock };
  return {
    kind: "poll",
    rows: listed
      ? [
          {
            cwd: "/p",
            kind: "interactive",
            startedAt: 0,
            sessionId: S,
            status,
            waitingFor,
          },
        ]
      : [],
    startedAt: stamp,
    endedAt: stamp,
    previousStartedAt: null,
  };
}

function summaries(type: string): AttentionSummary[] {
  return events
    .filter((e) => e.type === type)
    .map((e) => (e.data as { attention: AttentionSummary }).attention);
}

function openOne(): AttentionSummary {
  const list = domain.openSummaries();
  if (list.length !== 1) throw new Error(`open: ${list.length}`);
  return list[0] as AttentionSummary;
}

function rejected(outcome: AnswerOutcome) {
  if (outcome.ok) throw new Error("accepted");
  return { status: outcome.status, code: outcome.code, details: outcome.details };
}

beforeEach(async () => {
  vi.useFakeTimers();
  dir = mkdtempSync(join(tmpdir(), "ah-attention-hook-"));
  db = await openStore({ path: join(dir, "hub.db"), backupDir: dir });
  db.prepare(
    "INSERT INTO projects (id, root_path, name, color, created_at, updated_at) VALUES ('prj_1', '/p', 'p', '#46A758', 0, 0)",
  ).run();
  db.prepare(
    "INSERT INTO sessions (session_id, project_id, cwd, origin, state, state_since, activity_kind, activity_since, live, holder, first_seen_at, last_activity_at, updated_at) VALUES ('s1', 'prj_1', '/p', 'plugin', 'waiting', 0, 'calling_user', 0, 1, 'plugin', 0, 0, 0)",
  ).run();
  bus = new EventBus({ epoch: "ep_test" });
  events = [];
  bus.subscribe((event) => events.push(event));
  logLines = [];
  held = new HeldHooks();
  rec = { projectId: "prj_1", holder: "plugin", origin: "plugin", live: true, state: "waiting" };
  lastStateHookMono = Number.NEGATIVE_INFINITY;
  hookIdle = false;
  clock = 1_000_000;
  ids = 0;
  pollSoon = vi.fn();
  domain = new AttentionDomain({
    db,
    bus,
    log: createLogger({ dir: null, mirrorToStderr: true, stderr: (line) => logLines.push(line) }),
    roster: {
      entry: (sessionId) =>
        sessionId === S
          ? ({
              record: rec,
              get lastStateHookMono() {
                return lastStateHookMono;
              },
              get hookIdle() {
                return hookIdle;
              },
            } as unknown as RosterEntry)
          : undefined,
      wireIfInRoster: (sessionId) =>
        ({ sessionId, attentionCount: domain.count(sessionId) }) as unknown as Session,
    },
    responder: new ApprovalResponder({
      link: () => undefined,
      timeoutMs: 1000,
      held,
    }),
    answers: new AnswerLedger({ db, log: createLogger({ dir: null }) }),
    desk: () => true,
    deviceName: () => null,
    now: () => clock,
    newId: () => {
      ids += 1;
      return `att_01J9Z3K5V7X8Y9Z0A1B2C3D4E${ids}`;
    },
    held,
    pollSoon: () => pollSoon(),
    matchWaitMs: 500,
    hookGraceMs: 1000,
  });
});

afterEach(() => {
  domain.stop();
  vi.useRealTimers();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("hold and match (AD-50)", () => {
  it("PreToolUse before the PermissionRequest: opens at once, matched, channel hook", () => {
    domain.signal(preToolUse("toolu_1"));
    const request = hold(permissionRequest());
    expect(request.verdict).toBe("hold");
    expect(openOne()).toMatchObject({
      kind: "permission",
      toolName: "Bash",
      toolUseId: "toolu_1",
      agentId: null,
      channel: "hook",
      answerable: true,
      answerAt: null,
      state: "open",
    });
    expect(held.size).toBe(1);
    expect(domain.get(openOne().id)?.detail).toMatchObject({
      inputText: "touch secret-file.txt",
      suggestions: [{ suggestionId: "sug_0" }],
    });
  });

  it("PreToolUse within 500 ms after: the request opens when it arrives, same id", () => {
    hold(permissionRequest());
    expect(domain.openSummaries()).toHaveLength(0);
    vi.advanceTimersByTime(300);
    domain.signal(preToolUse("toolu_1"));
    expect(openOne().toolUseId).toBe("toolu_1");
    vi.advanceTimersByTime(1000);
    expect(summaries("attention.opened")).toHaveLength(1);
  });

  it("no PreToolUse in 500 ms: opens unmatched, matched later with attention.updated", () => {
    hold(permissionRequest());
    vi.advanceTimersByTime(499);
    expect(domain.openSummaries()).toHaveLength(0);
    vi.advanceTimersByTime(2);
    expect(openOne()).toMatchObject({ toolUseId: null, channel: "hook" });
    domain.signal(preToolUse("toolu_late"));
    expect(openOne().toolUseId).toBe("toolu_late");
    expect(summaries("attention.updated").at(-1)?.toolUseId).toBe("toolu_late");
    expect(domain.openSummaries()).toHaveLength(1);
    expect(held.size).toBe(1);
  });

  it("two identical calls in a row get distinct tool_use_ids", () => {
    domain.signal(preToolUse("toolu_1"));
    hold(permissionRequest());
    expect(openOne().toolUseId).toBe("toolu_1");
    domain.signal(hook("PostToolUse", { tool_name: "Bash", tool_use_id: "toolu_1" }));
    domain.signal(preToolUse("toolu_2"));
    hold(permissionRequest());
    expect(openOne().toolUseId).toBe("toolu_2");
    expect(summaries("attention.opened").map((a) => a.toolUseId)).toEqual(["toolu_1", "toolu_2"]);
  });

  it("a closed PreToolUse is not a candidate", () => {
    domain.signal(preToolUse("toolu_1"));
    domain.signal(hook("PostToolUse", { tool_name: "Bash", tool_use_id: "toolu_1" }));
    hold(permissionRequest());
    expect(domain.openSummaries()).toHaveLength(0);
    vi.advanceTimersByTime(600);
    expect(openOne().toolUseId).toBeNull();
  });

  it("a different input hash or tool does not match", () => {
    domain.signal(preToolUse("toolu_1", {}, "b".repeat(64)));
    hold(permissionRequest());
    vi.advanceTimersByTime(600);
    expect(openOne().toolUseId).toBeNull();
  });

  it("carries the subagent's agentId and matches only that agent's call", () => {
    domain.signal(preToolUse("toolu_main"));
    domain.signal(preToolUse("toolu_sub", { agent_id: "agent_1" }));
    hold(permissionRequest({ agent_id: "agent_1" }));
    expect(openOne()).toMatchObject({ agentId: "agent_1", toolUseId: "toolu_sub" });
  });

  it("offers only session suggestions; none when only file-writing ones came", () => {
    domain.signal(preToolUse("toolu_1"));
    hold(permissionRequest(), [LOCAL, { ...LOCAL, destination: "userSettings" }]);
    expect(domain.get(openOne().id)?.detail?.suggestions).toEqual([]);
  });
});

describe("released at once", () => {
  it("holder host, unknown session, no slot: 204, no request", () => {
    rec.holder = "host";
    expect(hold(permissionRequest()).verdict).toBe("release");
    rec.holder = "plugin";
    expect(hold(permissionRequest({ session_id: "nope" })).verdict).toBe("release");
    expect(domain.holdPermission(permissionRequest(), content(), null)).toBe("release");
    expect(domain.openSummaries()).toHaveLength(0);
    expect(held.size).toBe(0);
  });

  it("terminal sessions are released when holdTerminal is false (D2 variant)", () => {
    const d2 = new AttentionDomain({
      db,
      bus,
      log: createLogger({ dir: null }),
      roster: {
        entry: () => ({ record: rec }) as unknown as RosterEntry,
        wireIfInRoster: () => null,
      },
      responder: { answer: () => Promise.resolve({ kind: "ok" }) },
      desk: () => true,
      deviceName: () => null,
      holdTerminal: false,
    });
    rec.holder = "none";
    rec.origin = "cli";
    expect(d2.holdPermission(permissionRequest(), content(), "hold_9")).toBe("release");
    rec.origin = "background";
    expect(d2.holdPermission(permissionRequest(), content(), "hold_9")).toBe("hold");
    d2.stop();
  });
});

describe("answers through the held hook (AD-54)", () => {
  async function answer(behavior: "allow" | "deny", extra: Record<string, unknown> = {}) {
    domain.signal(preToolUse("toolu_1"));
    const request = hold(permissionRequest());
    const outcome = await domain.answer({
      attentionId: openOne().id,
      behavior,
      deviceId: null,
      ...extra,
    });
    return { request, outcome };
  }

  it("allow writes the decision with updatedInput; resolves answered_in_hub", async () => {
    const { request, outcome } = await answer("allow");
    expect(outcome.ok && outcome.summary).toMatchObject({
      state: "answered_in_hub",
      decision: "allow",
      channel: "hook",
    });
    expect(JSON.parse((await request.body) as string)).toEqual({
      hookSpecificOutput: {
        hookEventName: "PermissionRequest",
        decision: { behavior: "allow", updatedInput: INPUT },
      },
    });
    expect(held.size).toBe(0);
  });

  it("allow with a suggestion adds exactly that one as updatedPermissions", async () => {
    const { request } = await answer("allow", { suggestionId: "sug_0" });
    expect(JSON.parse((await request.body) as string).hookSpecificOutput.decision).toEqual({
      behavior: "allow",
      updatedInput: INPUT,
      updatedPermissions: [SUGGESTION],
    });
  });

  it("deny carries the message, or the default", async () => {
    const { request } = await answer("deny", { message: "use tmp" });
    expect(JSON.parse((await request.body) as string).hookSpecificOutput.decision).toEqual({
      behavior: "deny",
      message: "use tmp",
    });
    domain.signal(preToolUse("toolu_2"));
    const second = hold(permissionRequest());
    await domain.answer({ attentionId: openOne().id, behavior: "deny", deviceId: null });
    expect(JSON.parse((await second.body) as string).hookSpecificOutput.decision.message).toBe(
      "Denied in agent-hub",
    );
  });

  it("a second answer is already_resolved", async () => {
    const { outcome } = await answer("allow");
    expect(outcome.ok).toBe(true);
    const again = await domain.answer({
      attentionId: summaries("attention.resolved")[0]?.id as string,
      behavior: "deny",
      deviceId: null,
    });
    expect(rejected(again)).toMatchObject({ status: 409, code: ErrorCodes.alreadyResolved });
  });

  it("an unknown suggestion is 400 and the request stays open", async () => {
    domain.signal(preToolUse("toolu_1"));
    hold(permissionRequest());
    const outcome = await domain.answer({
      attentionId: openOne().id,
      behavior: "allow",
      suggestionId: "sug_7",
      deviceId: null,
    });
    expect(rejected(outcome).status).toBe(400);
    expect(domain.openSummaries()).toHaveLength(1);
  });
});

describe("answered elsewhere (AD-53)", () => {
  function open(): { body: Promise<string | null>; id: string } {
    domain.signal(preToolUse("toolu_1"));
    const request = hold(permissionRequest());
    return { body: request.body, id: openOne().id };
  }

  it("PostToolUse with the matched id: answered_elsewhere, connection released (204)", async () => {
    const { body, id } = open();
    domain.signal(hook("PostToolUse", { tool_name: "Bash", tool_use_id: "toolu_1" }));
    expect(domain.get(id)?.summary).toMatchObject({
      state: "answered_elsewhere",
      resolvedBy: "elsewhere",
    });
    expect(await body).toBeNull();
    expect(held.size).toBe(0);
    // A hub answer is too late.
    const late = await domain.answer({ attentionId: id, behavior: "allow", deviceId: null });
    expect(rejected(late)).toMatchObject({ status: 409, code: ErrorCodes.alreadyResolved });
  });

  it.each(["PostToolUseFailure", "PermissionDenied"] as const)("%s with the id", async (event) => {
    const { body, id } = open();
    domain.signal(hook(event, { tool_name: "Bash", tool_use_id: "toolu_1" }));
    expect(domain.get(id)?.summary.state).toBe("answered_elsewhere");
    expect(await body).toBeNull();
  });

  it("PostToolUseFailure with is_interrupt: gone by interrupt", () => {
    const { id } = open();
    domain.signal(
      hook(
        "PostToolUseFailure",
        { tool_name: "Bash", tool_use_id: "toolu_1" },
        { subagent: { isInterrupt: true } },
      ),
    );
    expect(domain.get(id)?.summary).toMatchObject({ state: "gone", resolvedBy: "interrupt" });
  });

  it.each([
    ["Stop", {}],
    ["StopFailure", {}],
    ["UserPromptSubmit", {}],
    ["PreToolUse", { tool_name: "Read", tool_use_id: "toolu_9" }],
    ["PostToolUse", { tool_name: "Read", tool_use_id: "toolu_9" }],
  ] as const)("the agent's next hook %s (deny elsewhere)", async (event, meta) => {
    const { body, id } = open();
    domain.signal(hook(event, { prompt_id: "p1", ...meta }));
    expect(domain.get(id)?.summary.state).toBe("answered_elsewhere");
    expect(await body).toBeNull();
  });

  it("FB-54: a task-notification prompt does not resolve an open request", () => {
    const { id } = open();
    domain.signal(
      hook("UserPromptSubmit", { prompt_id: "p9" }, { background: { notification: true } }),
    );
    expect(domain.get(id)?.summary.state).toBe("open");
  });

  it("a subagent's hook does not resolve the main agent's request (and the reverse)", () => {
    const { id } = open();
    domain.signal(hook("Stop", { agent_id: "agent_1" }));
    domain.signal(hook("PostToolUse", { tool_use_id: "toolu_x", agent_id: "agent_1" }));
    expect(domain.get(id)?.summary.state).toBe("open");
  });

  it("SessionEnd, not live and asleep: gone by session_end, released", async () => {
    const first = open();
    domain.signal(hook("SessionEnd"));
    expect(domain.get(first.id)?.summary).toMatchObject({
      state: "gone",
      resolvedBy: "session_end",
    });
    expect(await first.body).toBeNull();
    const second = open();
    rec.live = false;
    domain.signal(hook("Notification", { notification_type: "idle_prompt" }));
    expect(domain.get(second.id)?.summary.state).toBe("gone");
    rec.live = true;
    domain.signal(preToolUse("toolu_5"));
    const third = hold(permissionRequest());
    rec.state = "asleep";
    domain.signal(hook("Notification", { notification_type: "idle_prompt" }));
    expect(domain.get(openSummariesId())?.summary.state).toBe("gone");
    expect(await third.body).toBeNull();
  });

  function openSummariesId(): string {
    return summaries("attention.opened").at(-1)?.id as string;
  }

  it("a poll that started ≥ hookGraceMs after the open and is not waiting", async () => {
    const { body, id } = open();
    domain.signal(poll("busy", null, 500));
    expect(domain.get(id)?.summary.state).toBe("open");
    domain.signal(poll("busy", null, 600));
    expect(domain.get(id)?.summary.state).toBe("answered_elsewhere");
    expect(await body).toBeNull();
  });

  it("a poll still waiting for a permission keeps it open", () => {
    const { id } = open();
    domain.signal(poll("waiting", "permission prompt", 5000));
    expect(domain.get(id)?.summary.state).toBe("open");
    // A session the poll does not list proves nothing.
    domain.signal(poll("idle", null, 5000, false));
    expect(domain.get(id)?.summary.state).toBe("open");
  });

  it("a wait for input while a permission is open: the permission is not explained", () => {
    const { id } = open();
    domain.signal(poll("waiting", "input needed", 5000));
    expect(domain.get(id)?.summary.state).toBe("answered_elsewhere");
  });
});

describe("a closed connection is not an answer (AD-53, AD-56)", () => {
  it("poll still waiting: stays open, channel none, answerAt phpstorm; no wait: elsewhere", async () => {
    domain.signal(preToolUse("toolu_1"));
    const request = hold(permissionRequest());
    const id = openOne().id;
    held.closed(request.id);
    expect(pollSoon).toHaveBeenCalledTimes(1);
    expect(openOne()).toMatchObject({
      state: "open",
      channel: "none",
      answerable: false,
      answerAt: "phpstorm",
    });
    expect(summaries("attention.updated").at(-1)).toMatchObject({ channel: "none" });
    const refused = await domain.answer({ attentionId: id, behavior: "allow", deviceId: null });
    expect(rejected(refused)).toMatchObject({
      status: 422,
      code: ErrorCodes.notAnswerable,
      details: { answerAt: "phpstorm" },
    });
    domain.signal(poll("waiting", "permission prompt", 400));
    expect(domain.get(id)?.summary.state).toBe("open");
    domain.signal(poll("busy", null, 400));
    expect(domain.get(id)?.summary.state).toBe("answered_elsewhere");
  });

  it("answerAt follows the session's host", () => {
    rec.holder = "none";
    rec.origin = "cli";
    domain.signal(preToolUse("toolu_1"));
    const request = hold(permissionRequest());
    held.closed(request.id);
    expect(openOne().answerAt).toBe("terminal");
    rec.origin = "background";
    expect(domain.openSummaries()[0]?.answerAt).toBe("background");
  });

  it("an answer racing the close fails with channel_failed (502)", async () => {
    domain.signal(preToolUse("toolu_1"));
    const request = hold(permissionRequest());
    const id = openOne().id;
    // The domain still thinks the hold is open when the connection vanishes silently.
    held.release(request.id);
    const outcome = await domain.answer({ attentionId: id, behavior: "allow", deviceId: null });
    expect(rejected(outcome)).toMatchObject({ status: 502, code: ErrorCodes.channelFailed });
    expect(domain.get(id)?.summary.state).toBe("open");
  });

  it("closing while a request still waits for its PreToolUse opens it with channel none", () => {
    const request = hold(permissionRequest());
    held.closed(request.id);
    expect(openOne()).toMatchObject({ channel: "none", toolUseId: null });
  });
});

describe("poll-only requests (AD-50, AD-55)", () => {
  it("permission prompt with no hook: kind permission, channel none, tool from the last PreToolUse", async () => {
    domain.signal(preToolUse("toolu_1", { tool_name: "Write" }));
    domain.signal(hook("PostToolUse", { tool_name: "Write", tool_use_id: "toolu_1" }));
    domain.signal(poll("waiting", "permission prompt", 5000));
    expect(openOne()).toMatchObject({
      kind: "permission",
      toolName: "Write",
      channel: "none",
      answerable: false,
      answerAt: "phpstorm",
      agentId: null,
    });
    const refused = await domain.answer({
      attentionId: openOne().id,
      behavior: "allow",
      deviceId: null,
    });
    expect(rejected(refused)).toMatchObject({ status: 422, details: { answerAt: "phpstorm" } });
    // A second poll still waiting opens no second request.
    domain.signal(poll("waiting", "permission prompt", 5000));
    expect(domain.openSummaries()).toHaveLength(1);
    // It resolves when the wait ends.
    domain.signal(poll("busy", null, 5000));
    expect(domain.openSummaries()).toHaveLength(0);
    expect(summaries("attention.resolved")[0]).toMatchObject({ state: "answered_elsewhere" });
  });

  it("tool unknown without a PreToolUse", () => {
    domain.signal(poll("waiting", "permission prompt", 5000));
    expect(openOne().toolName).toBe("unknown");
  });

  it("input needed: kind question, empty questions, 422 not_answerable, resolves with the wait", async () => {
    rec.holder = "none";
    rec.origin = "cli";
    domain.signal(poll("waiting", "input needed", 5000));
    const summary = openOne();
    expect(summary).toMatchObject({
      kind: "question",
      channel: "none",
      answerable: false,
      answerAt: "terminal",
    });
    expect(domain.get(summary.id)?.detail).toMatchObject({ questions: [] });
    const refused = await domain.answer({
      attentionId: summary.id,
      behavior: "allow",
      answers: { q: "a" },
      deviceId: null,
    });
    expect(rejected(refused)).toMatchObject({ status: 422, code: ErrorCodes.notAnswerable });
    domain.signal(poll("idle", null, 5000));
    expect(domain.openSummaries()).toHaveLength(0);
  });

  it("a wait a hook explained a moment ago is not poll-only; a host session never gets one", () => {
    lastStateHookMono = clock + 5000 - 100;
    domain.signal(poll("waiting", "permission prompt", 5000));
    expect(domain.openSummaries()).toHaveLength(0);
    lastStateHookMono = Number.NEGATIVE_INFINITY;
    rec.holder = "host";
    domain.signal(poll("waiting", "permission prompt", 5000));
    expect(domain.openSummaries()).toHaveLength(0);
  });

  it("FB-27: hooks say the turn ended, so a poll-only input needed opens no question", () => {
    rec.holder = "none";
    rec.origin = "cli";
    hookIdle = true;
    domain.signal(poll("waiting", "input needed", 5000));
    expect(domain.openSummaries()).toHaveLength(0);
    // A permission wait is not the idle prompt.
    domain.signal(poll("waiting", "permission prompt", 5000));
    expect(openOne().kind).toBe("permission");
  });

  it("FB-27: an open poll-only question resolves gone once the hooks say the turn ended", () => {
    rec.holder = "none";
    rec.origin = "cli";
    domain.signal(poll("waiting", "input needed", 5000));
    expect(openOne().kind).toBe("question");
    hookIdle = true;
    domain.signal(poll("waiting", "input needed", 5000));
    expect(domain.openSummaries()).toHaveLength(0);
    expect(summaries("attention.resolved")[0]).toMatchObject({ state: "gone" });
  });

  it("an open hook request explains the wait: no second request", () => {
    domain.signal(preToolUse("toolu_1"));
    hold(permissionRequest());
    domain.signal(poll("waiting", "permission prompt", 5000));
    expect(domain.openSummaries()).toHaveLength(1);
  });

  it("a poll that started before the last resolution opens nothing", () => {
    domain.signal(preToolUse("toolu_1"));
    hold(permissionRequest());
    const stale = poll("waiting", "permission prompt", 5000);
    clock += 1000;
    domain.signal(hook("PostToolUse", { tool_name: "Bash", tool_use_id: "toolu_1" }));
    domain.signal(stale);
    expect(domain.openSummaries()).toHaveLength(0);
  });
});

describe("AD-18: nothing of the input after resolve", () => {
  it("events, logs and stored rows carry no tool input or suggestion", async () => {
    domain.signal(preToolUse("toolu_1"));
    hold(permissionRequest());
    await domain.answer({
      attentionId: openOne().id,
      behavior: "allow",
      suggestionId: "sug_0",
      deviceId: null,
    });
    const stored = JSON.stringify(db.prepare("SELECT * FROM attention_requests").all());
    for (const text of [stored, JSON.stringify(events), logLines.join("\n")]) {
      expect(text).not.toContain("secret-file");
      expect(text).not.toContain("acceptEdits");
    }
    expect(db.prepare("SELECT detail_json FROM attention_requests").get()).toEqual({
      detail_json: null,
    });
  });
});

describe("review fixes", () => {
  it("a late finish of an older call does not resolve; a newer call's finish does (rule 2)", () => {
    domain.signal(preToolUse("toolu_old", { tool_name: "Read" }, "b".repeat(64)));
    clock += 50;
    domain.signal(preToolUse("toolu_1"));
    hold(permissionRequest());
    const { id } = openOne();
    clock += 50;
    domain.signal(hook("PostToolUse", { tool_name: "Read", tool_use_id: "toolu_old" }));
    expect(domain.get(id)?.summary.state).toBe("open");
    // A call that started after the request opened cannot, while the request waits.
    clock += 50;
    domain.signal(
      hook("PreToolUse", { tool_name: "Read", tool_use_id: "toolu_new", prompt_id: "p1" }),
    );
    expect(domain.get(id)?.summary.state).toBe("answered_elsewhere");
  });

  it("after stop() a late PermissionRequest is released, not held", () => {
    domain.stop();
    const request = hold(permissionRequest());
    expect(request.verdict).toBe("release");
    expect(held.size).toBe(0);
    expect(domain.openSummaries()).toHaveLength(0);
  });

  it("hooks of a session the roster did not admit are not tracked", () => {
    domain.signal(preToolUse("toolu_z", { session_id: "nope" }));
    expect(
      (
        domain as unknown as { candidates: { lastToolName(s: string): string | null } }
      ).candidates.lastToolName("nope"),
    ).toBeNull();
  });

  it("a refused late match (duplicate tool_use_id) leaves the request unmatched", () => {
    domain.signal(preToolUse("toolu_1"));
    hold(permissionRequest());
    hold(permissionRequest());
    vi.advanceTimersByTime(600);
    const unmatched = domain.openSummaries().find((item) => item.toolUseId === null);
    expect(unmatched).toBeDefined();
    domain.signal(preToolUse("toolu_1"));
    expect(domain.openSummaries().find((item) => item.id === unmatched?.id)?.toolUseId).toBeNull();
    expect(
      db.prepare("SELECT tool_use_id FROM attention_requests WHERE id = ?").get(unmatched?.id),
    ).toEqual({ tool_use_id: null });
  });

  it("a PreToolUse that matches a pending request still resolves the agent's other requests", () => {
    domain.signal(preToolUse("toolu_1"));
    hold(permissionRequest());
    const first = openOne().id;
    hold(permissionRequest()); // pending: its only candidate is taken
    domain.signal(preToolUse("toolu_2"));
    const states = Object.fromEntries(
      domain.openSummaries().map((item) => [item.id, item.toolUseId]),
    );
    expect(domain.get(first)?.summary.state).toBe("answered_elsewhere");
    expect(Object.values(states)).toEqual(["toolu_2"]);
  });

  it("hold_refused is logged only for a prompt that would be held", () => {
    rec.holder = "host";
    domain.holdPermission(permissionRequest(), content(), null);
    expect(logLines.some((line) => line.includes("hold_refused"))).toBe(false);
    rec.holder = "plugin";
    expect(domain.holdPermission(permissionRequest(), content(), null)).toBe("release");
    expect(logLines.some((line) => line.includes("hold_refused"))).toBe(true);
  });
});

describe("questions through the held hook (E03 story 3)", () => {
  const ASK = {
    questions: [
      {
        question: "Which secret colour?",
        header: "Colour",
        multiSelect: false,
        options: [{ label: "Red", description: "warm" }, { label: "Blue" }],
      },
    ],
  };
  const ASK_META = { tool_name: "AskUserQuestion" };

  function openQuestion(): { body: Promise<string | null>; id: string } {
    domain.signal(preToolUse("toolu_q", ASK_META));
    const request = hold(permissionRequest(ASK_META), [], ASK);
    return { body: request.body, id: openOne().id };
  }

  it("opens kind question with detail questions; a pending one counts for P5'", () => {
    domain.signal(permissionRequest(ASK_META));
    const request = hold(permissionRequest(ASK_META), [], ASK);
    expect(request.verdict).toBe("hold");
    expect(domain.hasOpenQuestion(S)).toBe(true); // still matching its PreToolUse
    vi.advanceTimersByTime(600);
    const summary = openOne();
    expect(summary).toMatchObject({
      kind: "question",
      channel: "hook",
      toolName: "AskUserQuestion",
    });
    expect(domain.get(summary.id)?.detail?.questions).toMatchObject([
      { question: "Which secret colour?", header: "Colour", multiSelect: false },
    ]);
    expect(domain.hasOpenQuestion(S)).toBe(true);
    expect(JSON.stringify(events)).not.toContain("secret colour");
    expect(logLines.join("\n")).not.toContain("secret colour");
  });

  it("allow with answers: the decision carries updatedInput = input + answers", async () => {
    const { body, id } = openQuestion();
    const outcome = await domain.answer({
      attentionId: id,
      behavior: "allow",
      answers: { "Which secret colour?": "Blue" },
      deviceId: null,
    });
    expect(outcome.ok).toBe(true);
    expect(JSON.parse((await body) as string).hookSpecificOutput.decision).toEqual({
      behavior: "allow",
      updatedInput: { ...ASK, answers: { "Which secret colour?": "Blue" } },
    });
    expect(held.size).toBe(0);
  });

  it("invalid answers: 400, still open; decline is a deny", async () => {
    const { body, id } = openQuestion();
    const bad = await domain.answer({
      attentionId: id,
      behavior: "allow",
      answers: { "Which secret colour?": "Blue", extra: "x" },
      deviceId: null,
    });
    expect(rejected(bad)).toMatchObject({ status: 400, code: ErrorCodes.invalidAnswers });
    expect(domain.openSummaries()).toHaveLength(1);
    await domain.answer({ attentionId: id, behavior: "deny", deviceId: null });
    expect(JSON.parse((await body) as string).hookSpecificOutput.decision.behavior).toBe("deny");
  });

  it("PostToolUse of the matched AskUserQuestion: answered_elsewhere, hold released", async () => {
    const { body, id } = openQuestion();
    domain.signal(hook("PostToolUse", { ...ASK_META, tool_use_id: "toolu_q" }));
    expect(domain.get(id)?.summary).toMatchObject({ state: "answered_elsewhere" });
    expect(await body).toBeNull();
    expect(held.size).toBe(0);
    expect(domain.hasOpenQuestion(S)).toBe(false);
  });
});

describe("answer metrics (E03 story 6, requirement 1, AD-59)", () => {
  const metrics = () =>
    db
      .prepare("SELECT name, origin, detail FROM metric_events WHERE name LIKE 'answer.%'")
      .all()
      .map((row) => ({ ...row }));

  it("a hub answer to a question writes answer.question, origin hub, detail hook", async () => {
    const input = {
      questions: [{ question: "Which?", header: "H", options: [{ label: "Blue" }] }],
    };
    const meta = { tool_name: "AskUserQuestion" };
    domain.signal(preToolUse("toolu_q", meta));
    hold(permissionRequest(meta), null, input);
    const outcome = await domain.answer({
      attentionId: openOne().id,
      behavior: "deny",
      deviceId: null,
    });
    expect(outcome.ok).toBe(true);
    expect(metrics()).toEqual([{ name: "answer.question", origin: "hub", detail: "hook" }]);
  });

  it("answered elsewhere after its hold was released still names the hook", () => {
    domain.signal(preToolUse("toolu_1"));
    const request = hold(permissionRequest());
    domain.connectionClosed(request.id);
    expect(openOne().channel).toBe("none");
    domain.signal(hook("PostToolUse", { tool_name: "Bash", tool_use_id: "toolu_1" }));
    expect(metrics()).toEqual([{ name: "answer.approval", origin: "elsewhere", detail: "hook" }]);
  });

  it("a poll-only request answered elsewhere names the poll", () => {
    domain.signal(poll("waiting", "permission prompt"));
    expect(openOne().channel).toBe("none");
    rec.state = "working";
    domain.signal(poll("busy"));
    expect(domain.openSummaries()).toHaveLength(0);
    expect(metrics()).toEqual([{ name: "answer.approval", origin: "elsewhere", detail: "poll" }]);
  });

  it("a gone request writes none", () => {
    domain.signal(preToolUse("toolu_1"));
    hold(permissionRequest());
    domain.signal(hook("SessionEnd", {}));
    expect(domain.openSummaries()).toHaveLength(0);
    expect(metrics()).toEqual([]);
    expect(waits()).toEqual([]);
  });

  const waits = () =>
    db
      .prepare(
        "SELECT origin, device_kind, started_at, ended_at FROM metric_events WHERE name = 'attention.wait'",
      )
      .all()
      .map((row) => ({ ...row }));

  it("AD-79: an elsewhere answer writes attention.wait with origin elsewhere and no device kind", () => {
    domain.signal(poll("waiting", "permission prompt"));
    rec.state = "working";
    domain.signal(poll("busy"));
    expect(waits()).toEqual([expect.objectContaining({ origin: "elsewhere", device_kind: null })]);
  });

  it("AD-79: a hub answer by a paired device writes attention.wait with its kind", async () => {
    insertDevice(db, {
      id: "dev_phone",
      name: "phone",
      publicKeyJwk: { kty: "EC", crv: "P-256", x: "x", y: "y" },
      thumbprint: "t-phone",
      createdAt: 1,
      lastSeenAt: null,
      origin: "remote",
      formFactor: "phone",
      push: false,
    });
    domain.signal(preToolUse("toolu_1"));
    hold(permissionRequest());
    const outcome = await domain.answer({
      attentionId: openOne().id,
      behavior: "allow",
      deviceId: "dev_phone",
    });
    expect(outcome.ok).toBe(true);
    expect(waits()).toEqual([expect.objectContaining({ origin: "hub", device_kind: "phone" })]);
    expect(
      db.prepare("SELECT device_kind FROM metric_events WHERE name = 'answer.approval'").get(),
    ).toEqual({ device_kind: "phone" });
  });

  it("a failed metric write leaves the resolve standing", () => {
    domain.signal(preToolUse("toolu_1"));
    hold(permissionRequest());
    const { id } = openOne();
    db.exec("DROP TABLE metric_events");
    domain.signal(hook("PostToolUse", { tool_name: "Bash", tool_use_id: "toolu_1" }));
    expect(domain.get(id)?.summary.state).toBe("answered_elsewhere");
  });
});
