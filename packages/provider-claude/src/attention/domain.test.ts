/**
 * The attention domain (E03 story 1): lifecycle, the compare-and-set races (two answers;
 * answer vs host close; channel failure), host routing inputs, the suggestion filter, the boot
 * sweep and AD-18 nulling. A fake responder stands in for the host channel.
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
import { EventBus } from "@agent-hub/core/internal/events/bus";
import { createLogger } from "@agent-hub/core/internal/log";
import { type Db, openStore } from "@agent-hub/core/internal/store/db";
import type { PermissionRequestFrame, ReadyFrame } from "@agent-hub/session-host/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  ChannelOutcome,
  Responder,
  RoutedAnswer,
  RoutedRequest,
} from "../control/approval-responder.ts";
import type { ClaudeEntry as RosterEntry } from "../sessions.ts";
import type { HostSignal } from "../signals.ts";
import { afterObservers, commitApplied, type RosterSink } from "../sink.ts";
import { type AnswerOutcome, AttentionDomain, suggestionShapes } from "./domain.ts";

const T = Date.parse("2026-12-01T10:00:00.000Z");
const SESSION = "s1";
const SESSION_SUGGESTION = { type: "setMode", mode: "acceptEdits", destination: "session" };

interface Call {
  request: RoutedRequest;
  answer: RoutedAnswer;
  settle: (outcome: ChannelOutcome) => void;
}

/** Answers stay pending until the test settles them (or settle at once with `auto`). */
class FakeResponder implements Responder {
  calls: Call[] = [];
  auto: ChannelOutcome | null = null;
  answer(request: RoutedRequest, answer: RoutedAnswer): Promise<ChannelOutcome> {
    return new Promise((resolve) => {
      this.calls.push({ request, answer, settle: resolve });
      if (this.auto) resolve(this.auto);
    });
  }
}

let dir: string;
let db: Db;
let bus: EventBus;
let events: EventEnvelope[];
let logLines: string[];
let responder: FakeResponder;
let domain: AttentionDomain;
let clock: number;
let ids: number;

function request(extra: Partial<PermissionRequestFrame> = {}): PermissionRequestFrame {
  return {
    t: "permission.request",
    requestId: "req_1",
    toolUseId: "toolu_1",
    toolName: "Bash",
    agentId: null,
    inputPreview: '{"command":"touch secret-file.txt"}',
    input: { command: "touch secret-file.txt" },
    suggestions: [SESSION_SUGGESTION],
    decisionReason: "Wants to touch a file",
    at: new Date(T).toISOString(),
    ...extra,
  };
}

function hostSignal(frame: HostSignal["frame"]): HostSignal {
  return { kind: "host", sessionId: SESSION, frame, at: { wall: clock, mono: clock } };
}

function ready(pending: PermissionRequestFrame[]): ReadyFrame {
  return {
    t: "ready",
    v: 1,
    hostVersion: "test",
    sessionId: SESSION,
    pid: 1,
    claudePid: 2,
    projectRoot: "/p",
    cwd: "/p",
    origin: "launch",
    startedAt: new Date(T).toISOString(),
    state: "waiting",
    waitingFor: "permission_prompt",
    permissionMode: "default",
    model: null,
    pending,
    lastTurn: null,
  };
}

function opened(): AttentionSummary {
  const event = events.find((e) => e.type === "attention.opened");
  if (!event) throw new Error("no attention.opened");
  return (event.data as { attention: AttentionSummary }).attention;
}

function rejectedWith(outcome: AnswerOutcome) {
  if (outcome.ok) throw new Error("accepted");
  return { status: outcome.status, code: outcome.code, details: outcome.details };
}

/** Every text cell of every table (the at-rest scan of criterion 8). */
function allStoredText(): string {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all() as Array<{ name: string }>;
  return tables
    .map(({ name }) => JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all()))
    .join("\n");
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "ah-attention-"));
  db = await openStore({ path: join(dir, "hub.db"), backupDir: dir });
  db.prepare(
    "INSERT INTO projects (id, root_path, name, color, created_at, updated_at) VALUES ('prj_1', '/p', 'p', '#46A758', 0, 0)",
  ).run();
  db.prepare(
    "INSERT INTO sessions (session_id, project_id, cwd, origin, state, state_since, activity_kind, activity_since, live, holder, first_seen_at, last_activity_at, updated_at) VALUES ('s1', 'prj_1', '/p', 'hub', 'waiting', 0, 'calling_user', 0, 1, 'host', 0, 0, 0)",
  ).run();
  bus = new EventBus({ epoch: "ep_test" });
  events = [];
  bus.subscribe((event) => events.push(event));
  logLines = [];
  responder = new FakeResponder();
  clock = T;
  ids = 0;
  domain = new AttentionDomain({
    db,
    bus,
    log: createLogger({ dir: null, mirrorToStderr: true, stderr: (line) => logLines.push(line) }),
    roster: {
      entry: (sessionId) =>
        sessionId === SESSION ? ({ record: { projectId: "prj_1" } } as RosterEntry) : undefined,
      wireIfInRoster: (sessionId) =>
        ({ sessionId, attentionCount: domain.count(sessionId) }) as unknown as Session,
    },
    responder,
    desk: () => true,
    deviceName: (deviceId) => (deviceId === "dev_1" ? "Phone" : null),
    now: () => clock,
    newId: () => {
      ids += 1;
      return `att_01J9Z3K5V7X8Y9Z0A1B2C3D4E${ids}`;
    },
  });
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("attention domain: opening", () => {
  it("opens a host request: summary in the event, detail by request, count +1", () => {
    domain.hostPermission(SESSION, request({ agentId: "agent_sub_1" }));
    const summary = opened();
    expect(summary).toEqual({
      id: "att_01J9Z3K5V7X8Y9Z0A1B2C3D4E1",
      sessionId: SESSION,
      projectId: "prj_1",
      agentId: "agent_sub_1",
      kind: "permission",
      toolName: "Bash",
      toolUseId: "toolu_1",
      state: "open",
      channel: "host",
      answerable: true,
      answerAt: null,
      openedAt: new Date(T).toISOString(),
      resolvedAt: null,
      resolvedBy: null,
      decision: null,
      deviceName: null,
    });
    // Events carry no tool input (AD-51); the count follows in session.updated.
    expect(JSON.stringify(events)).not.toContain("secret-file");
    expect(events.map((e) => e.type)).toEqual(["attention.opened", "session.updated"]);
    expect(events[1]?.data).toMatchObject({ session: { attentionCount: 1 } });
    expect(domain.count(SESSION)).toBe(1);
    expect(domain.openSummaries()).toEqual([summary]);
    expect(domain.get(summary.id)?.detail).toEqual({
      title: null,
      description: "Wants to touch a file",
      inputText: "touch secret-file.txt",
      cut: false,
      questions: [],
      suggestions: [
        {
          suggestionId: "sug_0",
          label: "Allow all edits for this session",
          scope: "edits",
          subject: null,
        },
      ],
    });
    const row = db
      .prepare("SELECT state, desk, host_request_id, detail_json FROM attention_requests")
      .get() as Record<string, unknown>;
    expect(row).toMatchObject({ state: "open", desk: 1, host_request_id: "req_1" });
    expect(String(row.detail_json)).toContain("touch secret-file.txt");
    // A repeated frame (e.g. ready.pending after the request) opens nothing new.
    domain.hostPermission(SESSION, request());
    expect(domain.count(SESSION)).toBe(1);
  });

  it("logs suggestion shapes only: type, destination and field names, no rule content", () => {
    expect(
      suggestionShapes([
        SESSION_SUGGESTION,
        {
          type: "addRules",
          rules: [{ toolName: "Bash", ruleContent: "rm -rf secret-dir" }],
          behavior: "allow",
          destination: "localSettings",
        },
        "x",
      ]),
    ).toEqual([
      "setMode:session[destination,mode,type]",
      "addRules:localSettings[behavior,destination,rules,type]",
      "other",
    ]);
    domain.hostPermission(SESSION, request());
    expect(logLines.join("\n")).toContain("setMode:session[destination,mode,type]");
    expect(logLines.join("\n")).not.toContain("secret-file");
  });

  it("opens nothing for an unknown session", () => {
    domain.hostPermission("other", request());
    expect(domain.count(SESSION)).toBe(0);
    expect(events).toEqual([]);
  });

  it("offers only the session-scope suggestion of five destinations", () => {
    domain.hostPermission(
      SESSION,
      request({
        suggestions: [
          { type: "addRules", rules: [], behavior: "allow", destination: "localSettings" },
          { type: "addRules", rules: [], behavior: "allow", destination: "projectSettings" },
          { type: "addRules", rules: [], behavior: "allow", destination: "userSettings" },
          { type: "addDirectories", directories: ["/tmp"], destination: "cliArg" },
          SESSION_SUGGESTION,
        ],
      }),
    );
    expect(domain.get(opened().id)?.detail?.suggestions).toEqual([
      {
        suggestionId: "sug_4",
        label: "Allow all edits for this session",
        scope: "edits",
        subject: null,
      },
    ]);
  });
});

describe("attention domain: frames of one socket read (production scheduler)", () => {
  const sinkOf = (): RosterSink => ({
    roster: {} as never,
    bus,
    log: createLogger({ dir: null }),
    afterApply: (signal) => domain.signal(signal),
  });

  it("a request right after `ready` stays open", async () => {
    const sink = sinkOf();
    commitApplied(sink, hostSignal(ready([])), []);
    afterObservers(sink, () => domain.hostPermission(SESSION, request()));
    await new Promise((resolve) => setImmediate(resolve));
    expect(domain.count(SESSION)).toBe(1);
  });

  it("a close right after a `ready` that lists the request leaves nothing open", async () => {
    const sink = sinkOf();
    commitApplied(sink, hostSignal(ready([request()])), []);
    afterObservers(sink, () =>
      domain.hostPermission(SESSION, {
        t: "permission.closed",
        requestId: "req_1",
        reason: "aborted",
      } as never),
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(events.map((event) => event.type)).toContain("attention.opened");
    expect(domain.count(SESSION)).toBe(0);
  });
});

describe("attention domain: answering", () => {
  it("allow: routes the request's own input, resolves answered_in_hub and drops the detail", async () => {
    responder.auto = { kind: "ok" };
    domain.hostPermission(SESSION, request());
    const { id } = opened();
    clock = T + 2500;
    const outcome = await domain.answer({
      attentionId: id,
      behavior: "allow",
      deviceId: "dev_1",
    });
    expect(outcome.ok && outcome.summary).toMatchObject({
      state: "answered_in_hub",
      decision: "allow",
      resolvedBy: "hub",
      deviceName: "Phone",
      answerable: false,
      resolvedAt: new Date(T + 2500).toISOString(),
    });
    expect(responder.calls).toHaveLength(1);
    expect(responder.calls[0]?.request).toEqual({
      sessionId: SESSION,
      channel: "host",
      hostRequestId: "req_1",
      holdId: null,
      toolUseId: "toolu_1",
      pid: null,
      input: { command: "touch secret-file.txt" },
    });
    expect(responder.calls[0]?.answer).toEqual({
      behavior: "allow",
      message: null,
      suggestion: null,
    });
    expect(domain.get(id)).toMatchObject({ summary: { state: "answered_in_hub" }, detail: null });
    expect(domain.count(SESSION)).toBe(0);
    expect(events.map((e) => e.type)).toEqual([
      "attention.opened",
      "session.updated",
      "attention.resolved",
      "session.updated",
    ]);
    // AD-18: nothing of the input is stored once resolved, nor in any event or log line.
    expect(allStoredText()).not.toContain("secret-file");
    expect(JSON.stringify(events)).not.toContain("secret-file");
    expect(logLines.join("\n")).not.toContain("secret-file");
  });

  it("allow with a suggestion routes exactly the object Claude Code sent", async () => {
    responder.auto = { kind: "ok" };
    domain.hostPermission(SESSION, request());
    const outcome = await domain.answer({
      attentionId: opened().id,
      behavior: "allow",
      suggestionId: "sug_0",
      deviceId: "dev_1",
    });
    expect(outcome.ok).toBe(true);
    expect(responder.calls[0]?.answer.suggestion).toBe(SESSION_SUGGESTION);
  });

  it("deny passes the message and stores it nowhere; a blank message falls back", async () => {
    responder.auto = { kind: "ok" };
    domain.hostPermission(SESSION, request());
    const outcome = await domain.answer({
      attentionId: opened().id,
      behavior: "deny",
      message: "use the tmp folder",
      deviceId: "dev_1",
    });
    expect(outcome.ok && outcome.summary).toMatchObject({
      state: "answered_in_hub",
      decision: "deny",
    });
    expect(responder.calls[0]?.answer).toEqual({
      behavior: "deny",
      message: "use the tmp folder",
      suggestion: null,
    });
    expect(allStoredText()).not.toContain("tmp folder");
    expect(logLines.join("\n")).not.toContain("tmp folder");

    domain.hostPermission(SESSION, request({ requestId: "req_2", toolUseId: "toolu_2" }));
    const second = domain.openSummaries()[0]?.id as string;
    await domain.answer({ attentionId: second, behavior: "deny", message: "  ", deviceId: null });
    expect(responder.calls[1]?.answer.message).toBeNull();
  });

  it("refuses a bad body with 400 and leaves the request open with nothing sent", async () => {
    responder.auto = { kind: "ok" };
    domain.hostPermission(SESSION, request());
    const { id } = opened();
    for (const bad of [
      { behavior: "allow" as const, suggestionId: "sug_9" },
      { behavior: "deny" as const, suggestionId: "sug_0" },
      { behavior: "allow" as const, answers: { "Pick one?": "A" } },
    ]) {
      expect(
        rejectedWith(await domain.answer({ attentionId: id, deviceId: null, ...bad })),
      ).toEqual({
        status: 400,
        code: ErrorCodes.badRequest,
        details: undefined,
      });
    }
    expect(responder.calls).toEqual([]);
    expect(domain.openSummaries().map((s) => s.state)).toEqual(["open"]);
    expect((await domain.answer({ attentionId: id, behavior: "allow", deviceId: null })).ok).toBe(
      true,
    );
  });

  it("two answers at once: exactly one reaches the channel, the other gets already_resolved", async () => {
    domain.hostPermission(SESSION, request());
    const { id } = opened();
    const first = domain.answer({ attentionId: id, behavior: "allow", deviceId: "dev_1" });
    const second = domain.answer({ attentionId: id, behavior: "deny", deviceId: "dev_2" });
    await Promise.resolve();
    expect(responder.calls).toHaveLength(1);
    // Still waiting on the wire while answering.
    expect(domain.openSummaries()[0]?.state).toBe("open");
    responder.calls[0]?.settle({ kind: "ok" });
    expect((await first).ok).toBe(true);
    expect(rejectedWith(await second)).toEqual({
      status: 409,
      code: ErrorCodes.alreadyResolved,
      details: { state: "answered_in_hub", resolvedBy: "hub" },
    });
    expect(responder.calls).toHaveLength(1);
  });

  it("a second answer waiting on a failed first one runs the compare-and-set again and wins", async () => {
    domain.hostPermission(SESSION, request());
    const { id } = opened();
    const first = domain.answer({ attentionId: id, behavior: "allow", deviceId: "dev_1" });
    const second = domain.answer({ attentionId: id, behavior: "deny", deviceId: "dev_2" });
    await Promise.resolve();
    responder.calls[0]?.settle({ kind: "failed", why: "timeout" });
    expect(rejectedWith(await first).code).toBe(ErrorCodes.channelFailed);
    await new Promise((resolve) => setImmediate(resolve));
    expect(responder.calls).toHaveLength(2);
    responder.calls[1]?.settle({ kind: "ok" });
    expect(await second).toMatchObject({ ok: true, summary: { decision: "deny" } });
  });

  it("channel failure: 502, open again, a later answer wins", async () => {
    domain.hostPermission(SESSION, request());
    const { id } = opened();
    responder.auto = { kind: "failed", why: "timeout" };
    expect(
      rejectedWith(await domain.answer({ attentionId: id, behavior: "allow", deviceId: null })),
    ).toMatchObject({ status: 502, code: ErrorCodes.channelFailed });
    expect(domain.openSummaries()).toHaveLength(1);
    expect(domain.count(SESSION)).toBe(1);
    responder.auto = { kind: "ok" };
    expect((await domain.answer({ attentionId: id, behavior: "allow", deviceId: null })).ok).toBe(
      true,
    );
  });

  it("a host close during answering is held: the ack wins over it", async () => {
    domain.hostPermission(SESSION, request());
    const { id } = opened();
    const answer = domain.answer({ attentionId: id, behavior: "allow", deviceId: null });
    await Promise.resolve();
    domain.hostPermission(SESSION, {
      t: "permission.closed",
      requestId: "req_1",
      reason: "interrupted",
      by: "core",
    });
    expect(domain.openSummaries()).toHaveLength(1);
    responder.calls[0]?.settle({ kind: "ok" });
    expect(await answer).toMatchObject({ ok: true, summary: { state: "answered_in_hub" } });
  });

  it("a host close during answering applies when the channel then fails (409)", async () => {
    domain.hostPermission(SESSION, request());
    const { id } = opened();
    const answer = domain.answer({ attentionId: id, behavior: "allow", deviceId: null });
    await Promise.resolve();
    domain.hostSignal(hostSignal({ t: "exiting", reason: "claude_exit", code: 1, at: "x" }));
    domain.hostPermission(SESSION, {
      t: "permission.closed",
      requestId: "req_1",
      reason: "interrupted",
      by: "core",
    });
    responder.calls[0]?.settle({ kind: "failed", why: "closed" });
    // The first held signal (HL4) decides.
    expect(rejectedWith(await answer)).toEqual({
      status: 409,
      code: ErrorCodes.alreadyResolved,
      details: { state: "gone", resolvedBy: "session_end" },
    });
    expect(domain.count(SESSION)).toBe(0);
  });

  it("an ack that says the request is gone resolves it gone (409)", async () => {
    domain.hostPermission(SESSION, request());
    responder.auto = { kind: "gone", code: "no_such_request" };
    expect(
      rejectedWith(
        await domain.answer({ attentionId: opened().id, behavior: "allow", deviceId: null }),
      ),
    ).toEqual({
      status: 409,
      code: ErrorCodes.alreadyResolved,
      details: { state: "gone", resolvedBy: "session_end" },
    });
  });

  it("answers an unknown id with 404 and a resolved one with 409", async () => {
    expect(
      rejectedWith(
        await domain.answer({
          attentionId: "att_01J9Z3K5V7X8Y9Z0A1B2C3D4XX",
          behavior: "allow",
          deviceId: null,
        }),
      ).code,
    ).toBe(ErrorCodes.attentionNotFound);
    domain.hostPermission(SESSION, request());
    const { id } = opened();
    domain.hostPermission(SESSION, {
      t: "permission.closed",
      requestId: "req_1",
      reason: "interrupted",
      by: "core",
    });
    expect(
      rejectedWith(await domain.answer({ attentionId: id, behavior: "allow", deviceId: null })),
    ).toEqual({
      status: 409,
      code: ErrorCodes.alreadyResolved,
      details: { state: "gone", resolvedBy: "interrupt" },
    });
    expect(responder.calls).toEqual([]);
  });
});

describe("attention domain: host signals", () => {
  it("closed interrupted → gone by interrupt; cancelled → gone by session_end; answered elsewhere → answered_elsewhere", () => {
    domain.hostPermission(SESSION, request());
    domain.hostPermission(SESSION, request({ requestId: "req_2", toolUseId: "toolu_2" }));
    domain.hostPermission(SESSION, request({ requestId: "req_3", toolUseId: "toolu_3" }));
    domain.hostPermission(SESSION, {
      t: "permission.closed",
      requestId: "req_1",
      reason: "interrupted",
      by: "core",
    });
    domain.hostPermission(SESSION, {
      t: "permission.closed",
      requestId: "req_2",
      reason: "cancelled",
      by: "signal",
    });
    domain.hostPermission(SESSION, {
      t: "permission.closed",
      requestId: "req_3",
      reason: "answered",
      by: "signal",
    });
    const resolved = events
      .filter((e) => e.type === "attention.resolved")
      .map((e) => (e.data as { attention: AttentionSummary }).attention)
      .map(({ state, resolvedBy }) => ({ state, resolvedBy }));
    expect(resolved).toEqual([
      { state: "gone", resolvedBy: "interrupt" },
      { state: "gone", resolvedBy: "session_end" },
      { state: "answered_elsewhere", resolvedBy: "elsewhere" },
    ]);
    expect(domain.count(SESSION)).toBe(0);
  });

  it("a host exit as the real host sends it (closed cancelled, then exiting) is session_end", () => {
    domain.hostPermission(SESSION, request());
    domain.hostPermission(SESSION, {
      t: "permission.closed",
      requestId: "req_1",
      reason: "cancelled",
      by: "core",
    });
    domain.hostSignal(hostSignal({ t: "exiting", reason: "stop_command", code: 0, at: "x" }));
    expect(domain.get(opened().id)?.summary).toMatchObject({
      state: "gone",
      resolvedBy: "session_end",
    });
    expect(events.filter((e) => e.type === "attention.resolved")).toHaveLength(1);
  });

  it("HL4 ends the session's requests; a link lost with the host alive keeps them", () => {
    domain.hostPermission(SESSION, request());
    domain.hostSignal(hostSignal({ t: "link_lost", hostAlive: true }));
    expect(domain.count(SESSION)).toBe(1);
    domain.hostSignal(hostSignal({ t: "link_lost", hostAlive: false }));
    expect(domain.count(SESSION)).toBe(0);
    expect(domain.get(opened().id)?.summary).toMatchObject({
      state: "gone",
      resolvedBy: "session_end",
    });
  });

  it("ready.pending opens unknown requests and ends the session's others", () => {
    domain.hostPermission(SESSION, request());
    const kept = request({ requestId: "req_2", toolUseId: "toolu_2" });
    domain.hostPermission(SESSION, kept);
    domain.hostSignal(
      hostSignal(ready([kept, request({ requestId: "req_3", toolUseId: "toolu_3" })])),
    );
    expect(domain.openSummaries().map((s) => s.toolUseId)).toEqual(["toolu_2", "toolu_3"]);
    expect(domain.get(opened().id)?.summary).toMatchObject({
      state: "gone",
      resolvedBy: "reconcile",
    });
  });

  it("boot reloads rows a previous run left open (nothing emitted); the host's replay keeps the id", () => {
    domain.hostPermission(SESSION, request());
    const { id } = opened();
    const bus2 = new EventBus({ epoch: "ep_test2" });
    const events2: EventEnvelope[] = [];
    bus2.subscribe((event) => events2.push(event));
    const next = new AttentionDomain({
      db,
      bus: bus2,
      log: createLogger({ dir: null }),
      roster: {
        entry: () =>
          ({ record: { projectId: "prj_1", live: true, state: "waiting" } }) as RosterEntry,
        wireIfInRoster: () => null,
      },
      responder,
      desk: () => false,
      deviceName: () => null,
      now: () => clock + 1000,
    });
    expect(next.boot()).toBe(1);
    expect(events2).toEqual([]);
    expect(next.get(id)).toMatchObject({
      summary: { state: "open", channel: "host" },
      detail: { inputText: "touch secret-file.txt" },
    });
    next.hostSignal(hostSignal(ready([request()])));
    expect(next.openSummaries().map((s) => s.id)).toEqual([id]);
    expect(events2).toEqual([]);
  });

  it("a row whose host no longer lists it is gone by the host's ready (E02 rule), detail and input dropped", () => {
    domain.hostPermission(SESSION, request());
    const { id } = opened();
    const next = new AttentionDomain({
      db,
      bus,
      log: createLogger({ dir: null }),
      roster: {
        entry: () => ({ record: { projectId: "prj_1" } }) as RosterEntry,
        wireIfInRoster: () => null,
      },
      responder,
      desk: () => false,
      deviceName: () => null,
      now: () => clock + 1000,
    });
    next.boot();
    next.hostSignal(hostSignal(ready([])));
    expect(next.get(id)).toEqual({
      summary: expect.objectContaining({ state: "gone", resolvedBy: "reconcile" }),
      detail: null,
    });
    expect(allStoredText()).not.toContain("secret-file");
  });
});

const ASK_INPUT = {
  questions: [
    {
      question: "Which secret colour?",
      header: "Colour",
      multiSelect: false,
      options: [{ label: "Red", description: "warm" }, { label: "Blue" }],
    },
  ],
};

function askRequest(): PermissionRequestFrame {
  return request({
    toolName: "AskUserQuestion",
    input: ASK_INPUT,
    inputPreview: JSON.stringify(ASK_INPUT),
    suggestions: [],
  });
}

describe("attention domain: questions (E03 story 3)", () => {
  it("opens kind question with detail questions; events and logs carry no text", () => {
    domain.hostPermission(SESSION, askRequest());
    const summary = opened();
    expect(summary).toMatchObject({
      kind: "question",
      toolName: "AskUserQuestion",
      channel: "host",
    });
    expect(domain.get(summary.id)?.detail?.questions).toEqual([
      {
        question: "Which secret colour?",
        header: "Colour",
        multiSelect: false,
        options: [
          { label: "Red", description: "warm" },
          { label: "Blue", description: null },
        ],
      },
    ]);
    expect(domain.hasOpenQuestion(SESSION)).toBe(true);
    expect(JSON.stringify(events)).not.toContain("secret colour");
    expect(logLines.join("\n")).not.toContain("secret colour");
  });

  it("allow with answers routes {...input, answers}; nothing is kept afterwards", async () => {
    responder.auto = { kind: "ok" };
    domain.hostPermission(SESSION, askRequest());
    const { id } = opened();
    const outcome = await domain.answer({
      attentionId: id,
      behavior: "allow",
      answers: { "Which secret colour?": "Blue" },
      deviceId: "dev_1",
    });
    expect(outcome.ok).toBe(true);
    expect(responder.calls[0]?.request.input).toEqual({
      ...ASK_INPUT,
      answers: { "Which secret colour?": "Blue" },
    });
    expect(domain.hasOpenQuestion(SESSION)).toBe(false);
    expect(allStoredText()).not.toContain("secret colour");
    expect(JSON.stringify(events)).not.toContain("secret colour");
    expect(logLines.join("\n")).not.toContain("secret colour");
  });

  it("rejects missing, unknown and absent answers with 400 invalid_answers, still open", async () => {
    domain.hostPermission(SESSION, askRequest());
    const { id } = opened();
    for (const answers of [
      undefined,
      {},
      { nope: "Red" },
      { "Which secret colour?": "Red", x: "y" },
    ]) {
      const outcome = await domain.answer({
        attentionId: id,
        behavior: "allow",
        answers,
        deviceId: null,
      });
      expect(rejectedWith(outcome)).toMatchObject({ status: 400, code: ErrorCodes.invalidAnswers });
    }
    expect(responder.calls).toHaveLength(0);
    expect(domain.count(SESSION)).toBe(1);
  });

  it("deny declines; deny with answers is bad_request", async () => {
    responder.auto = { kind: "ok" };
    domain.hostPermission(SESSION, askRequest());
    const { id } = opened();
    const bad = await domain.answer({
      attentionId: id,
      behavior: "deny",
      answers: { "Which secret colour?": "Red" },
      deviceId: null,
    });
    expect(rejectedWith(bad)).toMatchObject({ status: 400, code: ErrorCodes.badRequest });
    const outcome = await domain.answer({ attentionId: id, behavior: "deny", deviceId: null });
    expect(outcome.ok && outcome.summary).toMatchObject({ decision: "deny" });
    expect(responder.calls[0]?.request.input).toEqual(ASK_INPUT);
  });

  it("answers on a permission request stay bad_request", async () => {
    domain.hostPermission(SESSION, request());
    const outcome = await domain.answer({
      attentionId: opened().id,
      behavior: "allow",
      answers: { a: "b" },
      deviceId: null,
    });
    expect(rejectedWith(outcome)).toMatchObject({ status: 400, code: ErrorCodes.badRequest });
  });
});
