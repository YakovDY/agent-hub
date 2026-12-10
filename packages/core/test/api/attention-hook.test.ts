/**
 * E03 story 2 through the API and a real hook ingress together: a node-http fake shim posts
 * the hooks, the roster and attention domain react, a paired device answers through
 * `attention.answer`. Criteria 1–6, 9 and 10 (fake suggestions) and the at-rest scan. A fake
 * session host stands in for the launched session of criterion 9. No `claude` runs here.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  Attention,
  AttentionAnswerAccepted,
  type AttentionEventData,
  AttentionList,
  type AttentionSummary,
  CommandRejected,
  type EventEnvelope,
  ProjectsRegisterAccepted,
  SessionsLaunchAccepted,
  Snapshot,
  WeeklyMetrics,
} from "@agent-hub/contract";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { createLogger } from "../../src/log.ts";
import { boundPort, startHookIngress } from "../../src/providers/claude/hook-ingress/ingress.ts";
import type { PollSignal } from "../../src/providers/claude/signals.ts";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";
import { type DeviceClient, newCommandId } from "../support/device-client.ts";
import { shimPost } from "../support/fake-shim.ts";
import { createSandbox, type Sandbox } from "../support/sandbox.ts";
import { authed } from "../support/ws.ts";

const FAKE_HOST = fileURLToPath(new URL("../support/fake-host.mjs", import.meta.url));
const TOKEN = "dGVzdHRva2VudGVzdHRva2VudGVzdHRva2VudGVzdHQ";
const S1 = "11111111-1111-4111-8111-111111111111";
const MARKER = "secret-marker-7731.txt";
const INPUT = { command: `touch ${MARKER}` };
const SESSION_SUGGESTION = { type: "setMode", mode: "acceptEdits", destination: "session" };
const FILE_SUGGESTIONS = ["localSettings", "projectSettings", "userSettings", "cliArg"].map(
  (destination) => ({ type: "addRules", destination, behavior: "allow", rules: [] }),
);

interface Ctx {
  api: TestApi;
  client: DeviceClient;
  sandbox: Sandbox;
  projectId: string;
  projectDir: string;
  events: EventEnvelope[];
  ingress: FastifyInstance;
  port: number;
}

const open: Ctx[] = [];

async function setup(listen = false): Promise<Ctx> {
  const sandbox = createSandbox("api-attention-hook");
  const api = await createTestApi({
    homeDir: sandbox.dir("home"),
    listen,
    launcher: { sessionHostEntry: FAKE_HOST, launchTimeoutMs: 5000 },
  });
  const client = await pairedDevice(api, "Desk Mac");
  const projectDir = sandbox.dir("home/proj");
  const registered = await client.command("projects.register", {
    commandId: newCommandId(),
    path: projectDir,
  });
  const projectId = ProjectsRegisterAccepted.parse(registered.body).result.project.projectId;
  const events: EventEnvelope[] = [];
  api.bus.subscribe((event) => events.push(event));
  // The core's wiring (main.ts), minus the metrics and the conversation hub.
  const ingress = await startHookIngress({
    port: 0,
    token: TOKEN,
    onHook: (signal) => api.apply(signal).some((change) => change.kind === "hookSeen"),
    onPermissionRequest: (signal, content, hold) => {
      const admitted = api.apply(signal).some((change) => change.kind === "hookSeen");
      if (!admitted) return { admitted, hold: false };
      return {
        admitted,
        hold: api.attention.holdPermission(signal, content, hold.holdId) === "hold",
      };
    },
    held: api.held,
    onHeldClosed: (holdId) => api.attention.connectionClosed(holdId),
    log: createLogger({ dir: null }),
  });
  const ctx: Ctx = {
    api,
    client,
    sandbox,
    projectId,
    projectDir,
    events,
    ingress,
    port: boundPort(ingress),
  };
  open.push(ctx);
  return ctx;
}

function hostPids(api: TestApi): number[] {
  return api.logLines.flatMap((line) => {
    const parsed = JSON.parse(line) as { event?: string; hostPid?: number | null };
    return parsed.event === "host_spawned" && typeof parsed.hostPid === "number"
      ? [parsed.hostPid]
      : [];
  });
}

afterEach(async () => {
  for (const ctx of open.splice(0)) {
    for (const pid of hostPids(ctx.api)) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        // gone
      }
    }
    ctx.api.held.releaseAll();
    await ctx.ingress.close();
    await ctx.api.close();
    ctx.sandbox.remove();
  }
});

async function until<T>(what: string, check: () => T | null | undefined, ms = 5000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value !== null && value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function hookBody(ctx: Ctx, event: string, extra: Record<string, unknown> = {}) {
  return {
    hook_event_name: event,
    session_id: S1,
    cwd: ctx.projectDir,
    prompt_id: "p1",
    tool_name: "Bash",
    ...extra,
  };
}

function send(ctx: Ctx, event: string, extra: Record<string, unknown> = {}) {
  return shimPost(ctx.port, TOKEN, event, hookBody(ctx, event, extra));
}

/** A PreToolUse then a held PermissionRequest of the same call; resolves once it is open. */
async function heldPrompt(
  ctx: Ctx,
  options: { toolUseId?: string; agentId?: string; suggestions?: unknown[] } = {},
) {
  const toolUseId = options.toolUseId ?? "toolu_1";
  const agent = options.agentId ? { agent_id: options.agentId } : {};
  const pre = await send(ctx, "PreToolUse", {
    tool_use_id: toolUseId,
    tool_input: INPUT,
    ...agent,
  }).done;
  expect(pre.status).toBe(204);
  await until("session", () => ctx.api.roster.entry(S1));
  const shim = send(ctx, "PermissionRequest", {
    tool_input: INPUT,
    permission_suggestions: options.suggestions ?? [SESSION_SUGGESTION],
    ...agent,
  });
  const summary = await until("attention.opened", () =>
    attentionEvents(ctx, "attention.opened").find((a) => a.toolUseId === toolUseId),
  );
  return { shim, summary };
}

function attentionEvents(ctx: Ctx, type: string): AttentionSummary[] {
  return ctx.events
    .filter((event) => event.type === type)
    .map((event) => (event.data as AttentionEventData).attention);
}

function resolvedFor(ctx: Ctx, id: string): Promise<AttentionSummary> {
  return until("attention.resolved", () =>
    attentionEvents(ctx, "attention.resolved").find((a) => a.id === id),
  );
}

function answer(client: DeviceClient, body: Record<string, unknown>) {
  return client.command("attention.answer", { commandId: newCommandId(), ...body });
}

function rejection(result: { status: number; body: unknown }) {
  return { status: result.status, ...CommandRejected.parse(result.body).error };
}

async function detail(ctx: Ctx, id: string) {
  const read = await ctx.client.http({
    method: "GET",
    url: `/api/v1/attention/${id}`,
    token: ctx.client.token ?? "",
  });
  return Attention.parse(read.body);
}

async function snapshot(ctx: Ctx) {
  const read = await ctx.client.http({
    method: "GET",
    url: "/api/v1/snapshot",
    token: ctx.client.token ?? "",
  });
  return Snapshot.parse(read.body);
}

/** A poll `ms` after now (signal clocks are synthetic: the stamps move ahead of real time). */
function poll(
  status: string,
  waitingFor: string | null,
  ms: number,
  ctx: Ctx,
  sessionId = S1,
): PollSignal {
  const stamp = { wall: Date.now() + ms, mono: performance.now() + ms };
  return {
    kind: "poll",
    rows: [
      {
        cwd: ctx.projectDir,
        kind: "interactive",
        startedAt: 0,
        sessionId,
        status,
        waitingFor,
      },
    ],
    startedAt: stamp,
    endedAt: stamp,
    previousStartedAt: null,
  };
}

function storedText(ctx: Ctx): string {
  const tables = ctx.api.db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all() as Array<{ name: string }>;
  return tables
    .map(({ name }) => JSON.stringify(ctx.api.db.prepare(`SELECT * FROM "${name}"`).all()))
    .join("\n");
}

function storeBytes(ctx: Ctx): string {
  return ["hub.db", "hub.db-wal"]
    .map((name) => join(ctx.api.dir, name))
    .filter((path) => existsSync(path))
    .map((path) => readFileSync(path).toString("latin1"))
    .join("\n");
}

describe("held PermissionRequest through the API", { timeout: 30_000 }, () => {
  it("opens a matched hook request that the shim keeps held (criterion 1)", async () => {
    const ctx = await setup();
    const { shim, summary } = await heldPrompt(ctx, { agentId: "agent_sub_1" });
    expect(summary).toMatchObject({
      kind: "permission",
      toolName: "Bash",
      toolUseId: "toolu_1",
      agentId: "agent_sub_1",
      channel: "hook",
      answerable: true,
      state: "open",
      answerAt: null,
    });
    expect(ctx.api.held.size).toBe(1);
    const verdict = await Promise.race([
      shim.done,
      new Promise((r) => setTimeout(() => r("held"), 80)),
    ]);
    expect(verdict).toBe("held");
    const snap = await snapshot(ctx);
    expect(snap.attention.map((a) => a.id)).toEqual([summary.id]);
    expect(snap.sessions.find((s) => s.sessionId === S1)?.attentionCount).toBe(1);
    const read = await detail(ctx, summary.id);
    expect(read.detail).toMatchObject({
      inputText: INPUT.command,
      suggestions: [
        {
          suggestionId: "sug_0",
          label: "Allow all edits for this session",
          scope: "edits",
          subject: null,
        },
      ],
    });
    // Events carry no tool input (AD-51).
    expect(JSON.stringify(ctx.events)).not.toContain(MARKER);
    const list = AttentionList.parse(
      (
        await ctx.client.http({
          method: "GET",
          url: "/api/v1/attention?state=open",
          token: ctx.client.token ?? "",
        })
      ).body,
    );
    expect(list.items).toHaveLength(1);
  });

  it("allow with a session suggestion writes the contract's decision (criteria 2, 10)", async () => {
    const ctx = await setup();
    const { shim, summary } = await heldPrompt(ctx);
    const result = await answer(ctx.client, {
      attentionId: summary.id,
      behavior: "allow",
      suggestionId: "sug_0",
    });
    expect(result.status).toBe(200);
    expect(AttentionAnswerAccepted.parse(result.body).result.attention).toMatchObject({
      state: "answered_in_hub",
      decision: "allow",
      channel: "hook",
      deviceName: "Desk Mac",
    });
    const reply = await shim.done;
    expect(reply.status).toBe(200);
    expect(JSON.parse(reply.body)).toEqual({
      hookSpecificOutput: {
        hookEventName: "PermissionRequest",
        decision: {
          behavior: "allow",
          updatedInput: INPUT,
          updatedPermissions: [SESSION_SUGGESTION],
        },
      },
    });
    expect(ctx.api.held.size).toBe(0);
    expect((await detail(ctx, summary.id)).detail).toBeNull();
  });

  it("deny passes the user's message", async () => {
    const ctx = await setup();
    const { shim, summary } = await heldPrompt(ctx);
    const result = await answer(ctx.client, {
      attentionId: summary.id,
      behavior: "deny",
      message: "use the tmp folder",
    });
    expect(result.status).toBe(200);
    const reply = await shim.done;
    expect(JSON.parse(reply.body).hookSpecificOutput.decision).toEqual({
      behavior: "deny",
      message: "use the tmp folder",
    });
  });

  it("allowed elsewhere: PostToolUse resolves it, the shim gets 204, a later answer is 409 (criterion 3)", async () => {
    const ctx = await setup();
    const { shim, summary } = await heldPrompt(ctx);
    const post = await send(ctx, "PostToolUse", { tool_use_id: "toolu_1" }).done;
    expect(post.status).toBe(204);
    const resolved = await resolvedFor(ctx, summary.id);
    expect(resolved).toMatchObject({ state: "answered_elsewhere", resolvedBy: "elsewhere" });
    expect(await shim.done).toMatchObject({ status: 204, body: "" });
    expect(ctx.api.held.size).toBe(0);
    const late = await answer(ctx.client, { attentionId: summary.id, behavior: "allow" });
    expect(rejection(late)).toMatchObject({ status: 409, code: "already_resolved" });
  });

  it("denied elsewhere: the agent's next hook (Stop) resolves it (criterion 4)", async () => {
    const ctx = await setup();
    const { shim, summary } = await heldPrompt(ctx);
    await send(ctx, "Stop").done;
    expect((await resolvedFor(ctx, summary.id)).state).toBe("answered_elsewhere");
    expect((await shim.done).status).toBe(204);
  });

  it("denied elsewhere: a poll that no longer shows the wait resolves it (criterion 4)", async () => {
    const ctx = await setup();
    const { shim, summary } = await heldPrompt(ctx);
    ctx.api.apply(poll("busy", null, 3000, ctx));
    expect((await resolvedFor(ctx, summary.id)).state).toBe("answered_elsewhere");
    expect((await shim.done).status).toBe(204);
  });

  it("a closed connection is not an answer: stays open, channel none; no wait resolves it (criterion 5)", async () => {
    const ctx = await setup();
    const { shim, summary } = await heldPrompt(ctx);
    shim.abort();
    const updated = await until("channel none", () =>
      attentionEvents(ctx, "attention.updated").find(
        (a) => a.id === summary.id && a.channel === "none",
      ),
    );
    expect(updated).toMatchObject({ state: "open", answerable: false, answerAt: "terminal" });
    ctx.api.apply(poll("waiting", "permission prompt", 3000, ctx));
    expect((await snapshot(ctx)).attention).toHaveLength(1);
    const refused = await answer(ctx.client, { attentionId: summary.id, behavior: "allow" });
    expect(rejection(refused)).toMatchObject({
      status: 422,
      code: "not_answerable",
      details: { answerAt: "terminal" },
    });
    ctx.api.apply(poll("busy", null, 6000, ctx));
    expect((await resolvedFor(ctx, summary.id)).state).toBe("answered_elsewhere");
  });

  it("poll-only waits: permission and question, channel none, 422, resolved with the wait (criterion 6)", async () => {
    const ctx = await setup();
    await send(ctx, "PreToolUse", { tool_use_id: "toolu_p", tool_name: "Write", tool_input: {} })
      .done;
    await until("session", () => ctx.api.roster.entry(S1));
    await send(ctx, "PostToolUse", { tool_use_id: "toolu_p", tool_name: "Write" }).done;
    await new Promise((resolve) => setTimeout(resolve, 50));
    ctx.api.apply(poll("waiting", "permission prompt", 3000, ctx));
    const permission = await until("poll-only permission", () =>
      attentionEvents(ctx, "attention.opened").find((a) => a.kind === "permission"),
    );
    expect(permission).toMatchObject({
      toolName: "Write",
      channel: "none",
      answerable: false,
      answerAt: "terminal",
      toolUseId: null,
    });
    const refusedPermission = await answer(ctx.client, {
      attentionId: permission.id,
      behavior: "allow",
    });
    expect(rejection(refusedPermission)).toMatchObject({ status: 422, code: "not_answerable" });
    ctx.api.apply(poll("busy", null, 6000, ctx));
    expect((await resolvedFor(ctx, permission.id)).state).toBe("answered_elsewhere");

    ctx.api.apply(poll("waiting", "input needed", 9000, ctx));
    const question = await until("poll-only question", () =>
      attentionEvents(ctx, "attention.opened").find((a) => a.kind === "question"),
    );
    expect(question).toMatchObject({ channel: "none", answerable: false, answerAt: "terminal" });
    expect((await detail(ctx, question.id)).detail?.questions).toEqual([]);
    const refusedQuestion = await answer(ctx.client, {
      attentionId: question.id,
      behavior: "allow",
      answers: { q: "a" },
    });
    expect(rejection(refusedQuestion)).toMatchObject({ status: 422, code: "not_answerable" });
    ctx.api.apply(poll("idle", null, 12_000, ctx));
    expect((await resolvedFor(ctx, question.id)).state).toBe("answered_elsewhere");
  });

  describe("AskUserQuestion through the hook (story 3)", () => {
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

    async function heldQuestion(ctx: Ctx) {
      const meta = { tool_name: "AskUserQuestion", tool_use_id: "toolu_q", tool_input: ASK };
      await send(ctx, "PreToolUse", meta).done;
      await until("session", () => ctx.api.roster.entry(S1));
      const shim = send(ctx, "PermissionRequest", {
        tool_name: "AskUserQuestion",
        tool_input: ASK,
        permission_suggestions: [],
      });
      const summary = await until("attention.opened", () =>
        attentionEvents(ctx, "attention.opened").find((a) => a.toolUseId === "toolu_q"),
      );
      return { shim, summary };
    }

    it("opens kind question with questions; answers go back as updatedInput.answers", async () => {
      const ctx = await setup();
      const { shim, summary } = await heldQuestion(ctx);
      expect(summary).toMatchObject({ kind: "question", channel: "hook", answerable: true });
      expect((await detail(ctx, summary.id)).detail).toMatchObject({
        questions: [
          {
            question: "Which secret colour?",
            header: "Colour",
            multiSelect: false,
            options: [
              { label: "Red", description: "warm" },
              { label: "Blue", description: null },
            ],
          },
        ],
      });
      expect(JSON.stringify(ctx.events)).not.toContain("secret colour");
      expect(JSON.stringify(await snapshot(ctx))).not.toContain("secret colour");
      const bad = await answer(ctx.client, { attentionId: summary.id, behavior: "allow" });
      expect(rejection(bad)).toMatchObject({ status: 400, code: "invalid_answers" });
      const result = await answer(ctx.client, {
        attentionId: summary.id,
        behavior: "allow",
        answers: { "Which secret colour?": "Blue" },
      });
      expect(result.status).toBe(200);
      const reply = await shim.done;
      expect(JSON.parse(reply.body).hookSpecificOutput.decision).toEqual({
        behavior: "allow",
        updatedInput: { ...ASK, answers: { "Which secret colour?": "Blue" } },
      });
      expect(ctx.api.held.size).toBe(0);
      expect(storedText(ctx)).not.toContain("secret colour");
    });

    it("the PostToolUse of the matched call resolves it answered_elsewhere; the hold is released", async () => {
      const ctx = await setup();
      const { shim, summary } = await heldQuestion(ctx);
      await send(ctx, "PostToolUse", { tool_name: "AskUserQuestion", tool_use_id: "toolu_q" }).done;
      expect((await resolvedFor(ctx, summary.id)).state).toBe("answered_elsewhere");
      expect(await shim.done).toMatchObject({ status: 204, body: "" });
      expect(ctx.api.held.size).toBe(0);
    });
  });

  it("a hub-launched (host) session's hook is released at once and opens no second request (criterion 9)", async () => {
    const ctx = await setup();
    const launched = await ctx.client.command("sessions.launch", {
      commandId: newCommandId(),
      projectId: ctx.projectId,
      prompt: "do it [[perm]]",
    });
    expect(launched.status).toBe(200);
    const sessionId = SessionsLaunchAccepted.parse(launched.body).result.sessionId;
    const hostRequest = await until("host request", () =>
      attentionEvents(ctx, "attention.opened").find((a) => a.sessionId === sessionId),
    );
    expect(hostRequest.channel).toBe("host");
    const reply = await shimPost(ctx.port, TOKEN, "PermissionRequest", {
      hook_event_name: "PermissionRequest",
      session_id: sessionId,
      cwd: ctx.projectDir,
      tool_name: "Bash",
      tool_input: INPUT,
      permission_suggestions: [],
    }).done;
    expect(reply).toMatchObject({ status: 204, body: "" });
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(attentionEvents(ctx, "attention.opened")).toHaveLength(1);
    expect(ctx.api.held.size).toBe(0);
    // A non-host (harness) session prompting beside it: only that prompt is held.
    const { shim, summary } = await heldPrompt(ctx);
    expect(summary).toMatchObject({ sessionId: S1, channel: "hook" });
    expect(ctx.api.held.size).toBe(1);
    expect(attentionEvents(ctx, "attention.opened")).toHaveLength(2);
    expect(ctx.api.attention.openSummaries().find((a) => a.sessionId === sessionId)?.channel).toBe(
      "host",
    );
    const accepted = await answer(ctx.client, { attentionId: summary.id, behavior: "deny" });
    expect(accepted.status).toBe(200);
    expect((await shim.done).status).toBe(200);
  });

  it("fake suggestions naming only file-writing destinations are not offered (criterion 10)", async () => {
    const ctx = await setup();
    const { summary } = await heldPrompt(ctx, { suggestions: FILE_SUGGESTIONS });
    expect((await detail(ctx, summary.id)).detail?.suggestions).toEqual([]);
    const refused = await answer(ctx.client, {
      attentionId: summary.id,
      behavior: "allow",
      suggestionId: "sug_0",
    });
    expect(rejection(refused).status).toBe(400);
  });

  it("nothing of the input, suggestions or deny message survives the resolve (store, logs, events)", async () => {
    const ctx = await setup();
    const { shim, summary } = await heldPrompt(ctx);
    await answer(ctx.client, {
      attentionId: summary.id,
      behavior: "deny",
      message: "never-stored-message-5521",
    });
    await shim.done;
    ctx.api.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    // The typed message never reaches the store, even as bytes; the input and suggestions leave
    // every row (SQL view), the logs and the events (as in story 1's scan).
    expect(storeBytes(ctx)).not.toContain("never-stored-message-5521");
    for (const text of ["never-stored-message-5521", MARKER, "acceptEdits"]) {
      expect(storedText(ctx)).not.toContain(text);
      expect(ctx.api.logLines.join("\n")).not.toContain(text);
      expect(JSON.stringify(ctx.events)).not.toContain(text);
      expect(JSON.stringify(ctx.api.bus.resume(ctx.api.bus.epoch, 0))).not.toContain(text);
    }
    expect(
      ctx.api.db.prepare("SELECT detail_json FROM attention_requests WHERE state != 'open'").all(),
    ).toEqual([{ detail_json: null }]);
  });

  it("req 1-3 (E03 story 6): rows and answer metrics for hub, elsewhere and gone; desk 0 and 1; the weekly read", async () => {
    const ctx = await setup(true);
    const metricRows = () =>
      ctx.api.db
        .prepare(
          "SELECT name, origin, detail, started_at, ended_at FROM metric_events WHERE name LIKE 'answer.%' ORDER BY id",
        )
        .all() as Array<{
        name: string;
        origin: string;
        detail: string;
        started_at: number;
        ended_at: number;
      }>;
    const row = (id: string) =>
      ctx.api.db
        .prepare(
          "SELECT opened_at, resolved_at, resolved_by, decision, device_id, desk, state FROM attention_requests WHERE id = ?",
        )
        .get(id) as Record<string, number | string | null>;

    // No paired client connected: desk 0; answered in the hub.
    const first = await heldPrompt(ctx, { toolUseId: "toolu_1" });
    expect(row(first.summary.id)?.desk).toBe(0);
    const allowed = await answer(ctx.client, { attentionId: first.summary.id, behavior: "allow" });
    expect(allowed.status).toBe(200);
    expect((await first.shim.done).status).toBe(200);
    const hubRow = row(first.summary.id);
    expect(hubRow).toMatchObject({
      state: "answered_in_hub",
      resolved_by: "hub",
      decision: "allow",
      desk: 0,
    });
    expect(hubRow.device_id).toEqual(expect.any(String));
    expect(hubRow.resolved_at).toBeGreaterThanOrEqual(Number(hubRow.opened_at));

    // A paired client connected: desk 1; answered elsewhere (its own PostToolUse).
    const { socket } = await authed(ctx.api, ctx.client.token ?? "");
    const second = await heldPrompt(ctx, { toolUseId: "toolu_2" });
    expect(row(second.summary.id)?.desk).toBe(1);
    await send(ctx, "PostToolUse", { tool_use_id: "toolu_2" }).done;
    await resolvedFor(ctx, second.summary.id);
    expect(row(second.summary.id)).toMatchObject({ state: "answered_elsewhere", desk: 1 });
    await second.shim.done;

    // A session end: gone, no metric.
    const third = await heldPrompt(ctx, { toolUseId: "toolu_3" });
    await send(ctx, "SessionEnd").done;
    expect((await resolvedFor(ctx, third.summary.id)).state).toBe("gone");
    await third.shim.done;

    const metrics = metricRows();
    expect(metrics.map((m) => [m.name, m.origin, m.detail])).toEqual([
      ["answer.approval", "hub", "hook"],
      ["answer.approval", "elsewhere", "hook"],
    ]);
    for (const m of metrics) expect(m.started_at).toBe(m.ended_at);
    // Ids, kinds, origins, channels and times only (AD-18).
    expect(JSON.stringify(metrics)).not.toContain(MARKER);

    const weekly = await ctx.client.http({
      method: "GET",
      url: "/api/v1/metrics/weekly",
      token: ctx.client.token ?? "",
    });
    const read = WeeklyMetrics.parse(weekly.body);
    expect(read.attention).toMatchObject({
      count: 2,
      deskCount: 1,
      byKind: [
        { kind: "permission", count: 2 },
        { kind: "question", count: 0, medianMs: null },
      ],
      byResolution: { answered_in_hub: 1, answered_elsewhere: 1, gone: 1 },
    });
    expect(read.answers.byKind.filter((k) => k.kind === "approval")).toEqual([
      { kind: "approval", hub: 1, elsewhere: 1 },
    ]);
    expect(read.answers.byKind.filter((k) => k.kind === "question")).toEqual([
      { kind: "question", hub: 0, elsewhere: 0 },
    ]);
    socket.ws.close();
  });

  it("shutdown releases every held connection with 204 before the ingress closes", async () => {
    const ctx = await setup();
    const { shim } = await heldPrompt(ctx);
    ctx.api.attention.stop();
    expect(ctx.api.held.releaseAll()).toBe(1);
    expect(await shim.done).toMatchObject({ status: 204, body: "" });
  });
});
