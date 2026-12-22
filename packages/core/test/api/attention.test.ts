/**
 * E03 story 1 against a fake session host (`test/support/fake-host.mjs`) spawned by the real
 * launcher: criteria 1–6, 8, 9 and 11 — the snapshot field, the attention routes, the
 * `attention.answer` command and its errors, the `attention.*` events, two paired devices,
 * and the at-rest scans (hub.db, logs, the event ring buffer). No `claude` runs here.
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
  PairResponse,
  ProjectsRegisterAccepted,
  SessionsLaunchAccepted,
  Snapshot,
} from "@agent-hub/contract";
import { afterEach, describe, expect, it } from "vitest";
import type { Foreign } from "../../src/api/depth.ts";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";
import { DeviceClient, newCommandId } from "../support/device-client.ts";
import { createSandbox, type Sandbox } from "../support/sandbox.ts";

const FAKE_HOST = fileURLToPath(new URL("../support/fake-host.mjs", import.meta.url));
const INPUT = { command: "touch fake-perm.txt" };
const SESSION_SUGGESTION = { type: "setMode", mode: "acceptEdits", destination: "session" };
const DENY_MESSAGE = "use the tmp folder";

interface Ctx {
  api: TestApi;
  client: DeviceClient;
  sandbox: Sandbox;
  projectId: string;
  events: EventEnvelope[];
}

const open: Ctx[] = [];

async function setup(foreign?: Foreign): Promise<Ctx> {
  const sandbox = createSandbox("api-attention");
  const api = await createTestApi({
    homeDir: sandbox.dir("home"),
    launcher: { sessionHostEntry: FAKE_HOST, launchTimeoutMs: 5000 },
    ...(foreign === undefined ? {} : { foreign }),
  });
  const client = await pairedDevice(api, "Desk Mac");
  const registered = await client.command("projects.register", {
    commandId: newCommandId(),
    path: sandbox.dir("home/proj"),
  });
  const projectId = ProjectsRegisterAccepted.parse(registered.body).result.project.projectId;
  const events: EventEnvelope[] = [];
  api.bus.subscribe((event) => events.push(event));
  const ctx = { api, client, sandbox, projectId, events };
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
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function launch(ctx: Ctx, prompt: string): Promise<string> {
  const answer = await ctx.client.command("sessions.launch", {
    commandId: newCommandId(),
    projectId: ctx.projectId,
    prompt,
  });
  expect(answer.status).toBe(200);
  return SessionsLaunchAccepted.parse(answer.body).result.sessionId;
}

function attentionEvents(ctx: Ctx, type: string): AttentionSummary[] {
  return ctx.events
    .filter((event) => event.type === type)
    .map((event) => (event.data as AttentionEventData).attention);
}

/** The request the session's host opened (from `attention.opened`). */
function openedFor(ctx: Ctx, sessionId: string): Promise<AttentionSummary> {
  return until("attention.opened", () =>
    attentionEvents(ctx, "attention.opened").find((a) => a.sessionId === sessionId),
  );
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

async function snapshot(ctx: Ctx, client = ctx.client) {
  const read = await client.http({
    method: "GET",
    url: "/api/v1/snapshot",
    token: client.token ?? "",
  });
  return Snapshot.parse(read.body);
}

async function detail(ctx: Ctx, id: string) {
  const read = await ctx.client.http({
    method: "GET",
    url: `/api/v1/attention/${id}`,
    token: ctx.client.token ?? "",
  });
  return { status: read.status, body: read.body };
}

/** Every `permission.answer` the fake host received for the session. */
function hostAnswers(ctx: Ctx, sessionId: string): Array<Record<string, unknown>> {
  const path = join(ctx.api.hostHome.hosts, `${sessionId}.answers.jsonl`);
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** Every text cell of every table (what the store holds, read through SQL). */
function storedText(ctx: Ctx): string {
  const tables = ctx.api.db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all() as Array<{ name: string }>;
  return tables
    .map(({ name }) => JSON.stringify(ctx.api.db.prepare(`SELECT * FROM "${name}"`).all()))
    .join("\n");
}

/** The raw bytes of hub.db and its WAL. */
function storeBytes(ctx: Ctx): string {
  return ["hub.db", "hub.db-wal"]
    .map((name) => join(ctx.api.dir, name))
    .filter((path) => existsSync(path))
    .map((path) => readFileSync(path).toString("latin1"))
    .join("\n");
}

describe("attention requests of hub-launched agents", { timeout: 30_000 }, () => {
  it("shows unseen characters of the input as escapes and sends the agent its own input", async () => {
    const ctx = await setup();
    const sessionId = await launch(ctx, "do it [[perm]] [[marks]]");
    const summary = await openedFor(ctx, sessionId);
    const read = Attention.parse((await detail(ctx, summary.id)).body);
    expect(read.detail?.inputText).toBe("echo \\u202e ok");
    expect(read.detail?.description).toBe("Runs \\u200b it");
    // The producer's own copy is untouched: it is what the answer releases.
    expect(ctx.api.attention.get(summary.id)?.detail?.inputText).toBe("echo \u202e ok");
  });

  it("keeps a request of another machine's project from a hub while that link is not up", async () => {
    let owned = "";
    // The link is not started, so nothing tells the session apart; the stored project does.
    const ctx = await setup({
      provider: () => false,
      session: () => false,
      project: (id) => id === owned,
    });
    const summary = await openedFor(ctx, await launch(ctx, "do it [[perm]]"));
    const http = ctx.client.http;
    const hub = await DeviceClient.create(http);
    const paired = await http({
      method: "POST",
      url: "/api/v1/pair",
      body: {
        code: ctx.api.auth.createPairingCode(ctx.api.port()).code,
        name: "Other hub",
        publicKey: hub.publicKey,
        role: "core",
      },
    });
    hub.deviceId = PairResponse.parse(paired.body).device.deviceId;
    await hub.signIn();
    const read = (url: string) => http({ method: "GET", url, token: hub.token ?? "" });
    expect(AttentionList.parse((await read("/api/v1/attention")).body).items).toEqual([summary]);

    owned = ctx.projectId;
    expect(AttentionList.parse((await read("/api/v1/attention")).body).items).toEqual([]);
    expect((await read(`/api/v1/attention/${summary.id}`)).status).toBe(404);
    const refused = await answer(hub, { attentionId: summary.id, behavior: "allow" });
    expect(refused.status).toBe(404);

    owned = "";
    // Who of this hub answered is this hub's own matter.
    expect((await answer(ctx.client, { attentionId: summary.id, behavior: "allow" })).status).toBe(
      200,
    );
    const recent = await read("/api/v1/attention?state=recent");
    expect(AttentionList.parse(recent.body).items).toMatchObject([
      { id: summary.id, decision: "allow", deviceName: null },
    ]);
    const byId = Attention.parse((await read(`/api/v1/attention/${summary.id}`)).body);
    expect(byId.summary).toMatchObject({ id: summary.id, deviceName: null });
  });

  it("opens a request: snapshot, event without input, attentionCount 1, detail by GET (criterion 1)", async () => {
    const ctx = await setup();
    const started = Date.now();
    const sessionId = await launch(ctx, "do it [[perm]]");
    const summary = await openedFor(ctx, sessionId);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(summary).toMatchObject({
      sessionId,
      projectId: ctx.projectId,
      kind: "permission",
      toolName: "Bash",
      channel: "host",
      answerable: true,
      state: "open",
      agentId: null,
    });
    expect(summary.toolUseId).toMatch(/^toolu_fake_/);
    // Events carry no tool input (AD-51).
    expect(JSON.stringify(ctx.events)).not.toContain("fake-perm.txt");
    const updated = await until("attentionCount 1", () =>
      ctx.events.find(
        (e) =>
          e.type === "session.updated" &&
          (e.data as { session: { sessionId: string; attentionCount: number } }).session
            .sessionId === sessionId &&
          (e.data as { session: { attentionCount: number } }).session.attentionCount === 1,
      ),
    );
    expect(updated).toBeTruthy();
    const snap = await snapshot(ctx);
    expect(snap.attention).toEqual([summary]);
    expect(snap.sessions.find((s) => s.sessionId === sessionId)?.attentionCount).toBe(1);

    const read = await detail(ctx, summary.id);
    expect(read.status).toBe(200);
    expect(Attention.parse(read.body).detail).toEqual({
      title: null,
      description: "The agent wants to run a command",
      inputText: "touch fake-perm.txt",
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

    const list = await ctx.client.http({
      method: "GET",
      url: "/api/v1/attention?state=open&limit=10",
      token: ctx.client.token ?? "",
    });
    expect(AttentionList.parse(list.body).items).toEqual([summary]);
    // While open, the input is stored only in the row's detail_json.
    const stored = ctx.api.db
      .prepare("SELECT state, detail_json FROM attention_requests")
      .all() as Array<{ state: string; detail_json: string }>;
    expect(stored).toHaveLength(1);
    expect(stored[0]?.detail_json).toContain("fake-perm.txt");
  });

  it("allow: the host gets the request's own input; answered_in_hub with the device name (criterion 2)", async () => {
    const ctx = await setup();
    const sessionId = await launch(ctx, "[[perm]]");
    const { id } = await openedFor(ctx, sessionId);
    const result = await answer(ctx.client, { attentionId: id, behavior: "allow" });
    expect(result.status).toBe(200);
    expect(AttentionAnswerAccepted.parse(result.body).result.attention).toMatchObject({
      id,
      state: "answered_in_hub",
      decision: "allow",
      resolvedBy: "hub",
      deviceName: "Desk Mac",
      answerable: false,
    });
    expect(hostAnswers(ctx, sessionId)).toEqual([
      expect.objectContaining({
        t: "permission.answer",
        behavior: "allow",
        updatedInput: INPUT,
        message: null,
        interrupt: false,
      }),
    ]);
    expect(hostAnswers(ctx, sessionId)[0]).not.toHaveProperty("updatedPermissions");
    expect((await resolvedFor(ctx, id)).state).toBe("answered_in_hub");
    expect(Attention.parse((await detail(ctx, id)).body)).toMatchObject({
      summary: { state: "answered_in_hub" },
      detail: null,
    });
    const snap = await snapshot(ctx);
    expect(snap.attention).toEqual([]);
    expect(snap.sessions.find((s) => s.sessionId === sessionId)?.attentionCount).toBe(0);
    // Recent lists it.
    const recent = await ctx.client.http({
      method: "GET",
      url: "/api/v1/attention?state=recent",
      token: ctx.client.token ?? "",
    });
    expect(AttentionList.parse(recent.body).items.map((a) => a.id)).toEqual([id]);
  });

  it("deny with a message reaches the host and is stored nowhere; no content at rest (criteria 3, 8)", async () => {
    const ctx = await setup();
    const sessionId = await launch(ctx, "[[perm]]");
    const { id } = await openedFor(ctx, sessionId);
    const result = await answer(ctx.client, {
      attentionId: id,
      behavior: "deny",
      message: DENY_MESSAGE,
    });
    expect(result.status).toBe(200);
    expect(AttentionAnswerAccepted.parse(result.body).result.attention).toMatchObject({
      state: "answered_in_hub",
      decision: "deny",
    });
    expect(hostAnswers(ctx, sessionId)).toEqual([
      expect.objectContaining({ behavior: "deny", message: DENY_MESSAGE, updatedInput: null }),
    ]);
    await resolvedFor(ctx, id);
    // The command is recorded by body hash only.
    const commands = ctx.api.db
      .prepare("SELECT * FROM commands WHERE name = 'attention.answer'")
      .all();
    expect(commands).toHaveLength(1);
    ctx.api.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    expect(storeBytes(ctx)).not.toContain(DENY_MESSAGE);
    // Neither the message nor the input stays anywhere: store, logs, ring buffer.
    for (const text of [DENY_MESSAGE, "fake-perm.txt"]) {
      expect(storedText(ctx)).not.toContain(text);
      expect(ctx.api.logLines.join("\n")).not.toContain(text);
      const replay = ctx.api.bus.resume(ctx.api.bus.epoch, 0);
      expect(JSON.stringify(replay)).not.toContain(text);
    }
  });

  it("first answer wins between two paired devices; the host gets one permission.answer (criterion 4)", async () => {
    const ctx = await setup();
    const phone = await pairedDevice(ctx.api, "Phone");
    const sessionId = await launch(ctx, "[[perm]]");
    const { id } = await openedFor(ctx, sessionId);
    const [a, b] = await Promise.all([
      answer(ctx.client, { attentionId: id, behavior: "allow" }),
      answer(phone, { attentionId: id, behavior: "deny" }),
    ]);
    const results = [a, b].sort((x, y) => x.status - y.status);
    expect(results.map((r) => r.status)).toEqual([200, 409]);
    expect(rejection(results[1] as { status: number; body: unknown })).toMatchObject({
      status: 409,
      code: "already_resolved",
      details: { state: "answered_in_hub", resolvedBy: "hub" },
    });
    expect(hostAnswers(ctx, sessionId)).toHaveLength(1);
    // A later answer gets the same refusal and never reaches the host.
    expect(rejection(await answer(phone, { attentionId: id, behavior: "allow" }))).toMatchObject({
      status: 409,
      code: "already_resolved",
    });
    expect(hostAnswers(ctx, sessionId)).toHaveLength(1);
  });

  it("channel failure: no ack within 5 s is 502, the request is open again, a later answer wins (criterion 5)", async () => {
    const ctx = await setup();
    const sessionId = await launch(ctx, "[[perm-noack]]");
    const { id } = await openedFor(ctx, sessionId);
    const started = Date.now();
    expect(
      rejection(await answer(ctx.client, { attentionId: id, behavior: "allow" })),
    ).toMatchObject({
      status: 502,
      code: "channel_failed",
    });
    expect(Date.now() - started).toBeGreaterThanOrEqual(4900);
    const snap = await snapshot(ctx);
    expect(snap.attention.map((a) => [a.id, a.state])).toEqual([[id, "open"]]);
    expect(snap.sessions.find((s) => s.sessionId === sessionId)?.attentionCount).toBe(1);
    expect(attentionEvents(ctx, "attention.resolved")).toEqual([]);
    const later = await answer(ctx.client, { attentionId: id, behavior: "allow" });
    expect(later.status).toBe(200);
    expect(hostAnswers(ctx, sessionId)).toHaveLength(2);
  });

  it("an interrupt makes the request gone by interrupt; a host exit gone by session_end (criterion 6)", async () => {
    const ctx = await setup();
    const first = await launch(ctx, "[[perm]]");
    const one = await openedFor(ctx, first);
    const interrupt = await ctx.client.command("sessions.interrupt", {
      commandId: newCommandId(),
      sessionId: first,
    });
    expect(interrupt.status).toBe(200);
    expect(await resolvedFor(ctx, one.id)).toMatchObject({
      state: "gone",
      resolvedBy: "interrupt",
      decision: null,
    });
    expect(
      rejection(await answer(ctx.client, { attentionId: one.id, behavior: "allow" })),
    ).toMatchObject({
      status: 409,
      code: "already_resolved",
      details: { state: "gone", resolvedBy: "interrupt" },
    });

    // A host exit: like the real host, the fake closes the request `cancelled`, then `exiting`.
    const second = await launch(ctx, "[[perm]]");
    const two = await openedFor(ctx, second);
    const stop = await ctx.client.command("sessions.stop", {
      commandId: newCommandId(),
      sessionId: second,
      interrupt: false,
    });
    expect(stop.status).toBe(200);
    expect(await resolvedFor(ctx, two.id)).toMatchObject({
      state: "gone",
      resolvedBy: "session_end",
    });

    // A stop that interrupts the waiting turn closes it `interrupted` first.
    const third = await launch(ctx, "[[perm]]");
    const three = await openedFor(ctx, third);
    const interruptingStop = await ctx.client.command("sessions.stop", {
      commandId: newCommandId(),
      sessionId: third,
    });
    expect(interruptingStop.status).toBe(200);
    expect(await resolvedFor(ctx, three.id)).toMatchObject({
      state: "gone",
      resolvedBy: "interrupt",
    });
    expect((await snapshot(ctx)).attention).toEqual([]);
  });

  it("offers only the session-scope suggestion; allow with it sends exactly that object (criteria 9, 10)", async () => {
    const ctx = await setup();
    const all = await launch(ctx, "[[perm-all]]");
    const offered = await openedFor(ctx, all);
    const allDetail = Attention.parse((await detail(ctx, offered.id)).body).detail;
    expect(allDetail?.suggestions).toEqual([
      {
        suggestionId: "sug_0",
        label: "Allow all edits for this session",
        scope: "edits",
        subject: null,
      },
    ]);
    const none = await launch(ctx, "[[perm-nosession]]");
    const notOffered = await openedFor(ctx, none);
    expect(Attention.parse((await detail(ctx, notOffered.id)).body).detail?.suggestions).toEqual(
      [],
    );

    const result = await answer(ctx.client, {
      attentionId: offered.id,
      behavior: "allow",
      suggestionId: "sug_0",
    });
    expect(result.status).toBe(200);
    expect(hostAnswers(ctx, all)).toEqual([
      expect.objectContaining({
        behavior: "allow",
        updatedInput: INPUT,
        updatedPermissions: [SESSION_SUGGESTION],
      }),
    ]);
    // No rule-writing suggestion was ever sent.
    expect(JSON.stringify(hostAnswers(ctx, all))).not.toMatch(/Settings|cliArg/);
  });

  it("refuses a suggestion it did not offer, or one with deny: 400, still open, nothing sent (criterion 11)", async () => {
    const ctx = await setup();
    const sessionId = await launch(ctx, "[[perm-all]]");
    const { id } = await openedFor(ctx, sessionId);
    for (const body of [
      { behavior: "allow", suggestionId: "sug_1" },
      { behavior: "allow", suggestionId: "sug_9" },
      { behavior: "deny", suggestionId: "sug_0" },
      { behavior: "allow", answers: { "Pick one?": "A" } },
    ]) {
      expect(rejection(await answer(ctx.client, { attentionId: id, ...body }))).toMatchObject({
        status: 400,
        code: "bad_request",
      });
    }
    expect(hostAnswers(ctx, sessionId)).toEqual([]);
    expect((await snapshot(ctx)).attention.map((a) => a.state)).toEqual(["open"]);
    expect((await answer(ctx.client, { attentionId: id, behavior: "allow" })).status).toBe(200);
    expect(hostAnswers(ctx, sessionId)).toHaveLength(1);
  });

  it("names a subagent", async () => {
    const ctx = await setup();
    const sub = await launch(ctx, "[[perm-agent]]");
    expect((await openedFor(ctx, sub)).agentId).toBe("agent_sub_1");
  });

  it("opens an AskUserQuestion as a question and answers it with answers (story 3)", async () => {
    const ctx = await setup();
    const ask = await launch(ctx, "[[perm-ask]]");
    const summary = await openedFor(ctx, ask);
    expect(summary).toMatchObject({
      kind: "question",
      toolName: "AskUserQuestion",
      channel: "host",
    });
    // Events and the snapshot carry no question text (AD-18, AD-51).
    expect(JSON.stringify(ctx.events)).not.toContain("Pick one?");
    expect(JSON.stringify(await snapshot(ctx))).not.toContain("Pick one?");
    expect(Attention.parse((await detail(ctx, summary.id)).body).detail?.questions).toEqual([
      {
        question: "Pick one?",
        header: null,
        multiSelect: false,
        options: [
          { label: "A", description: null },
          { label: "B", description: null },
        ],
      },
    ]);
    // Invalid answers: 400, still open, nothing sent.
    for (const body of [
      { behavior: "allow" },
      { behavior: "allow", answers: {} },
      { behavior: "allow", answers: { "Other?": "A" } },
      { behavior: "allow", answers: { "Pick one?": "A", "Other?": "B" } },
    ]) {
      expect(
        rejection(await answer(ctx.client, { attentionId: summary.id, ...body })),
      ).toMatchObject({ status: 400, code: "invalid_answers" });
    }
    expect(
      rejection(
        await answer(ctx.client, {
          attentionId: summary.id,
          behavior: "deny",
          answers: { "Pick one?": "A" },
        }),
      ),
    ).toMatchObject({ status: 400, code: "bad_request" });
    expect(hostAnswers(ctx, ask)).toEqual([]);
    const ok = await answer(ctx.client, {
      attentionId: summary.id,
      behavior: "allow",
      answers: { "Pick one?": "B" },
    });
    expect(ok.status).toBe(200);
    expect(await resolvedFor(ctx, summary.id)).toMatchObject({ state: "answered_in_hub" });
    const sent = hostAnswers(ctx, ask);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      behavior: "allow",
      updatedInput: {
        questions: [{ question: "Pick one?" }],
        answers: { "Pick one?": "B" },
      },
    });
    expect(storedText(ctx)).not.toContain("Pick one?");
  });

  it("declines a question with a deny", async () => {
    const ctx = await setup();
    const ask = await launch(ctx, "[[perm-ask]]");
    const summary = await openedFor(ctx, ask);
    expect((await answer(ctx.client, { attentionId: summary.id, behavior: "deny" })).status).toBe(
      200,
    );
    expect(hostAnswers(ctx, ask)[0]).toMatchObject({ behavior: "deny" });
  });

  it("needs a token, answers 404 for an unknown id and 400 for a bad query", async () => {
    const ctx = await setup();
    const id = "att_01J9Z3K5V7X8Y9Z0A1B2C3D4E5";
    for (const url of ["/api/v1/attention", `/api/v1/attention/${id}`]) {
      expect((await ctx.client.http({ method: "GET", url })).status).toBe(401);
    }
    expect(
      (
        await ctx.client.http({
          method: "POST",
          url: "/api/v1/commands/attention.answer",
          body: { commandId: newCommandId(), attentionId: id, behavior: "allow" },
        })
      ).status,
    ).toBe(401);
    for (const missing of [id, "nope"]) {
      const read = await detail(ctx, missing);
      expect(read.status).toBe(404);
      expect(read.body).toMatchObject({ error: { code: "attention_not_found" } });
    }
    expect(
      rejection(await answer(ctx.client, { attentionId: id, behavior: "allow" })),
    ).toMatchObject({
      status: 404,
      code: "attention_not_found",
    });
    const bad = await ctx.client.http({
      method: "GET",
      url: "/api/v1/attention?state=closed",
      token: ctx.client.token ?? "",
    });
    expect(bad.status).toBe(400);
  });
});
