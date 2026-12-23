/**
 * `GET /api/v1/sessions/{id}/conversation`, the subagent route and the socket's
 * `subscribe`/`conversation` frames (E02 story 1, criteria 2, 5, 6, 7 and 8 at API level):
 * contract-parsed pages, paging by cursor, every error code, history-only sessions, live
 * frames on the event socket, the subscription limit, and no conversation content in the
 * store, the logs, the events or the replay buffer. The SDK is a fake: no `~/.claude`.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ConversationFrame,
  ConversationPage,
  ErrorEnvelope,
  ProjectsRegisterAccepted,
  SubscriptionFrame,
} from "@agent-hub/contract";
import type { AgentRow } from "@agent-hub/provider-claude/agents-poller/row";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyV1Report } from "../../src/providers/runtime/test-support.ts";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";
import { type DeviceClient, type HttpResult, newCommandId } from "../support/device-client.ts";
import { createSandbox, type Sandbox } from "../support/sandbox.ts";
import { assistantMessage, loadConversationFixture, userMessage } from "../support/transcript.ts";
import { authed, signedIn } from "../support/ws.ts";

const LIVE = "11111111-1111-4111-8111-111111111111";
const ASLEEP = "22222222-2222-4222-8222-222222222222";
const HISTORY_ONLY = "33333333-3333-4333-8333-333333333333";
const OUTSIDE = "44444444-4444-4444-8444-444444444444";

describe("conversation routes", () => {
  let api: TestApi;
  let sandbox: Sandbox;
  let client: DeviceClient;
  let root: string;

  beforeEach(async () => {
    sandbox = createSandbox("api-conversation");
    api = await createTestApi({ homeDir: sandbox.dir("home"), fakeClock: true });
    client = await pairedDevice(api);
    root = sandbox.dir("home/proj-a");
    const registered = await client.command("projects.register", {
      commandId: newCommandId(),
      path: root,
    });
    ProjectsRegisterAccepted.parse(registered.body);
  });
  afterEach(async () => {
    await api.close();
    sandbox.remove();
  });

  function poll(rows: Array<Partial<AgentRow>>): void {
    const at = { wall: api.clock.now, mono: api.clock.now };
    api.apply({
      kind: "poll",
      rows: rows.map((row) => ({
        cwd: root,
        kind: "interactive",
        startedAt: api.clock.now - 60_000,
        pid: 100,
        status: "idle",
        ...row,
      })) as AgentRow[],
      startedAt: at,
      endedAt: at,
    });
    api.clock.now += 2000;
  }

  function get(path: string, token: string | undefined = client.token ?? undefined) {
    return client.http({ method: "GET", url: path, ...(token === undefined ? {} : { token }) });
  }

  function conversation(id: string, query = ""): Promise<HttpResult> {
    return get(`/api/v1/sessions/${id}/conversation${query}`);
  }

  function expectError(result: HttpResult, status: number, code: string): void {
    expect(result.status, JSON.stringify(result.body)).toBe(status);
    expect(ErrorEnvelope.parse(result.body).error.code).toBe(code);
  }

  /** The recorded fixture as LIVE's transcript in proj-a. */
  function liveFromFixture() {
    const fixture = loadConversationFixture(root);
    poll([{ sessionId: LIVE, pid: 101 }]);
    api.conversationSdk.set(LIVE, fixture.messages, fixture.subagents);
    return fixture;
  }

  it("?after returns the items after that one, or the newest page as a reset (FB-83)", async () => {
    liveFromFixture();
    const whole = ConversationPage.parse((await conversation(LIVE)).body);
    const anchor = whole.items.at(-3)?.itemId ?? "";
    const next = ConversationPage.parse(
      (await conversation(LIVE, `?after=${encodeURIComponent(anchor)}`)).body,
    );
    expect(next.items).toEqual(whole.items.slice(-2));
    expect(next.headItemId).toBe(whole.headItemId);
    expect(next.reset).not.toBe(true);
    expect(next.session).toEqual(whole.session);

    const gone = ConversationPage.parse((await conversation(LIVE, "?after=nowhere")).body);
    expect(gone.reset).toBe(true);
    // The newest page itself, so a reader that starts over has it at once.
    expect(gone).toEqual({ ...whole, reset: true });
    const gap = ConversationPage.parse(
      (
        await conversation(
          LIVE,
          `?limit=2&after=${encodeURIComponent(whole.items[0]?.itemId ?? "")}`,
        )
      ).body,
    );
    expect([gap.reset, gap.items]).toEqual([true, whole.items.slice(-2)]);
    expect(gap.olderCursor).not.toBeNull();
    expectError(
      await get(`/api/v1/sessions/${LIVE}/subagents/x/conversation?after=${anchor}`),
      400,
      "bad_request",
    );
    expectError(await conversation(LIVE, `?after=${anchor}&before=x`), 400, "bad_request");
    expectError(await conversation(HISTORY_ONLY, `?after=${anchor}`), 404, "session_not_found");
  });

  it("reads a roster session's page: items in transcript order, contract-valid, head and live", async () => {
    const fixture = liveFromFixture();
    const response = await conversation(LIVE);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    const page = ConversationPage.parse(response.body);
    expect(page).toMatchObject({
      sessionId: LIVE,
      agentId: null,
      olderCursor: null,
      live: true,
      truncated: false,
    });
    expect(page.items.map((i) => i.kind)).toEqual([
      "user_text",
      "thinking",
      "assistant_text",
      "tool_call",
      "tool_result",
      "subagent_link",
      "tool_result",
      "assistant_text",
    ]);
    expect(page.headItemId).toBe(page.items.at(-1)?.itemId);
    // Every SDK call was scoped to this session and its cwd.
    expect(api.conversationSdk.calls.every((c) => c.sessionId === LIVE && c.dir === root)).toBe(
      true,
    );
    expect(page.items[0]?.itemId).toBe(`${fixture.messages[0]?.uuid}:0`);
  });

  it("pages back by olderCursor without gaps or duplicates; itemIds are stable", async () => {
    liveFromFixture();
    const full = ConversationPage.parse((await conversation(LIVE)).body).items;
    const seen: string[] = [];
    let cursor: string | null = null;
    let first = true;
    do {
      const query: string = `?limit=3${cursor ? `&before=${cursor}` : ""}`;
      const page = ConversationPage.parse((await conversation(LIVE, query)).body);
      expect(page.items.length).toBeLessThanOrEqual(3);
      expect(page.headItemId).toBe(first ? full.at(-1)?.itemId : null);
      seen.unshift(...page.items.map((i) => i.itemId));
      cursor = page.olderCursor;
      first = false;
    } while (cursor !== null);
    expect(seen).toEqual(full.map((i) => i.itemId));
    expect(new Set(seen).size).toBe(seen.length);
    const again = ConversationPage.parse((await conversation(LIVE)).body).items;
    expect(again).toEqual(full);
  });

  it("refuses a bad limit or cursor with 400 and needs a device token", async () => {
    liveFromFixture();
    for (const query of ["?limit=0", "?limit=501", "?limit=x", "?before=%%%", "?before=abc"]) {
      expectError(await conversation(LIVE, query), 400, "bad_request");
    }
    const unknownItem = Buffer.from(JSON.stringify({ b: "nope:0" })).toString("base64url");
    expectError(await conversation(LIVE, `?before=${unknownItem}`), 400, "bad_request");
    expectError(
      await get(`/api/v1/sessions/${LIVE}/conversation`, "forged"),
      401,
      "unauthenticated",
    );
    const subagent = await get(`/api/v1/sessions/${LIVE}/subagents/x/conversation`, "forged");
    expectError(subagent, 401, "unauthenticated");
  });

  it("reads a history-only session like a roster one, with live false", async () => {
    const fixture = loadConversationFixture(root);
    const sub = sandbox.dir("home/proj-a/pkg");
    api.reader.set(root, [
      {
        sessionId: HISTORY_ONLY,
        title: "Old",
        customTitle: "Old",
        summary: "Old",
        lastModified: api.clock.now - 60_000,
        createdAt: null,
        gitBranch: null,
        cwd: sub,
      },
    ]);
    api.conversationSdk.set(HISTORY_ONLY, fixture.messages);
    const page = ConversationPage.parse((await conversation(HISTORY_ONLY)).body);
    expect(page.live).toBe(false);
    expect(page.items).toHaveLength(8);
    expect(api.conversationSdk.reads(HISTORY_ONLY).map((c) => c.dir)).toEqual([sub]);
    // FB-101: the page names the project and the title the history list shows.
    expect(page.session).toMatchObject({ title: "Old" });
    expect(page.session?.projectId).toMatch(/^prj_/);
  });

  it("answers 404 for a session outside every registered root, without an SDK read", async () => {
    api.conversationSdk.set(OUTSIDE, [userMessage(OUTSIDE, "elsewhere")]);
    // Listed for the root only through a git worktree elsewhere (`includeWorktrees`).
    api.reader.set(root, [
      {
        sessionId: OUTSIDE,
        title: "Worktree",
        lastModified: api.clock.now - 60_000,
        createdAt: null,
        gitBranch: null,
        cwd: sandbox.dir("elsewhere/worktree"),
      },
    ]);
    expectError(await conversation(OUTSIDE), 404, "session_not_found");
    expectError(await conversation("..%2F..%2Fetc"), 404, "session_not_found");
    expectError(
      await get(`/api/v1/sessions/${OUTSIDE}/subagents/a1/conversation`),
      404,
      "session_not_found",
    );
    expect(api.conversationSdk.calls).toEqual([]);
  });

  it("answers 503 for a session of a configured provider, without an SDK read", async () => {
    const at = { wall: api.clock.now, mono: api.clock.now };
    applyV1Report(
      api.roster,
      "demo",
      {
        type: "session",
        sessionId: "s1",
        cwd: root,
        state: "idle",
        title: null,
        pid: null,
        waitingFor: null,
        tool: null,
      },
      at,
    );
    expectError(await conversation("demo:s1"), 503, "transcript_unavailable");
    expect(api.conversationSdk.calls).toEqual([]);
  });

  it("answers 404 for a missing transcript, 503 when the SDK read fails; [] of a live session is empty", async () => {
    poll([
      { sessionId: LIVE, pid: 101 },
      { sessionId: ASLEEP, pid: 102 },
    ]);
    api.deadPids.add(102);
    poll([{ sessionId: LIVE, pid: 101 }]);
    // FB-113: certainly no file: a lasting answer of its own, on the outline too.
    expectError(await conversation(ASLEEP), 404, "transcript_missing");
    expectError(await conversation(ASLEEP, "/outline"), 404, "transcript_missing");
    const empty = ConversationPage.parse((await conversation(LIVE)).body);
    expect(empty).toMatchObject({ items: [], headItemId: null, olderCursor: null, live: true });
    api.conversationSdk.set(LIVE, [userMessage(LIVE, "hi")]);
    api.conversationSdk.failWith = new Error("EACCES");
    expectError(await conversation(LIVE), 503, "transcript_unavailable");
    expect(api.logLines.join("\n")).toContain("conversation_read_failed");
  });

  it("reads a subagent trace in the same model; an unknown agentId is 404 subagent_not_found", async () => {
    const fixture = liveFromFixture();
    const trace = fixture.subagents[0];
    if (!trace) throw new Error("no trace");
    const link = ConversationPage.parse((await conversation(LIVE)).body).items.find(
      (i) => i.kind === "subagent_link",
    );
    expect(link?.subagent?.agentId).toBe(trace.agentId);
    const response = await get(`/api/v1/sessions/${LIVE}/subagents/${trace.agentId}/conversation`);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    const page = ConversationPage.parse(response.body);
    expect(page.agentId).toBe(trace.agentId);
    expect(page.items.map((i) => [i.kind, i.agentId])).toEqual([
      ["user_text", trace.agentId],
      ["assistant_text", trace.agentId],
    ]);
    expectError(
      await get(`/api/v1/sessions/${LIVE}/subagents/a0000000000000000/conversation`),
      404,
      "subagent_not_found",
    );
    expectError(
      await get(`/api/v1/sessions/${LIVE}/subagents/..%2F..%2Fx/conversation`),
      404,
      "subagent_not_found",
    );
  });
  it("flags the page of a removed session (FB-90): `removed` only then", async () => {
    liveFromFixture();
    expect(ConversationPage.parse((await conversation(LIVE)).body).removed).toBeUndefined();
    await client.command("sessions.remove", { commandId: newCommandId(), sessionId: LIVE });
    expect(ConversationPage.parse((await conversation(LIVE)).body).removed).toBe(true);
    await client.command("sessions.restore", { commandId: newCommandId(), sessionId: LIVE });
    expect(ConversationPage.parse((await conversation(LIVE)).body).removed).toBeUndefined();
  });
});

describe("conversation frames on the event socket", { timeout: 15_000 }, () => {
  let api: TestApi;
  let sandbox: Sandbox;
  let root: string;
  let token: string;

  beforeEach(async () => {
    sandbox = createSandbox("ws-conversation");
    api = await createTestApi({
      listen: true,
      homeDir: sandbox.dir("home"),
      conversation: { debounceMs: 20 },
    });
    const device = await signedIn(api);
    token = device.token ?? "";
    root = sandbox.dir("home/proj-a");
    const registered = await device.command("projects.register", {
      commandId: newCommandId(),
      path: root,
    });
    ProjectsRegisterAccepted.parse(registered.body);
    const now = Date.now();
    const at = { wall: now, mono: now };
    for (const sessionId of [
      LIVE,
      ...["5", "6", "7", "8"].map((d) => d.repeat(8) + LIVE.slice(8)),
    ]) {
      api.apply({
        kind: "poll",
        rows: [
          {
            sessionId,
            cwd: root,
            kind: "interactive",
            startedAt: now - 60_000,
            pid: 100,
            status: "idle",
          } as AgentRow,
        ],
        startedAt: at,
        endedAt: at,
      });
      api.conversationSdk.set(sessionId, [userMessage(sessionId, "hello")]);
    }
  });
  afterEach(async () => {
    await api.close();
    sandbox.remove();
  });

  const isOp =
    (op: string, sessionId = LIVE) =>
    (frame: unknown) =>
      (frame as { op?: string; sessionId?: string }).op === op &&
      (frame as { sessionId?: string }).sessionId === sessionId;

  it("acknowledges a subscribe, streams new items, and resubscribes with exactly the missed ones", async () => {
    const page = await api.conversation.page(LIVE, { before: null, limit: 200 });
    const { socket } = await authed(api, token);
    socket.ws.send(JSON.stringify({ op: "subscribe", sessionId: LIVE, after: page.headItemId }));
    expect(SubscriptionFrame.parse(await socket.next(isOp("subscription")))).toEqual({
      op: "subscription",
      sessionId: LIVE,
      status: "active",
    });
    const reply = assistantMessage(LIVE, [{ type: "text", text: "live reply" }]);
    api.conversationSdk.append(LIVE, reply);
    api.conversationHub.changed(LIVE);
    const frame = ConversationFrame.parse(await socket.next(isOp("conversation")));
    expect(frame.items.map((i) => i.itemId)).toEqual([`${reply.uuid}:0`]);
    expect(frame).toMatchObject({ reset: false, headItemId: `${reply.uuid}:0` });

    // The socket drops; two messages are written; a new socket resubscribes with its last id.
    socket.ws.close();
    const missed = [
      userMessage(LIVE, "m1"),
      assistantMessage(LIVE, [{ type: "text", text: "m2" }]),
    ];
    api.conversationSdk.append(LIVE, ...missed);
    const { socket: again } = await authed(api, token);
    again.ws.send(JSON.stringify({ op: "subscribe", sessionId: LIVE, after: `${reply.uuid}:0` }));
    await again.next(isOp("subscription"));
    const catchUp = ConversationFrame.parse(await again.next(isOp("conversation")));
    expect(catchUp.items.map((i) => i.itemId)).toEqual(missed.map((m) => `${m.uuid}:0`));

    // An itemId that is no longer in the transcript: reset.
    again.ws.send(JSON.stringify({ op: "subscribe", sessionId: LIVE, after: "gone:0" }));
    await again.next(isOp("subscription"));
    expect(ConversationFrame.parse(await again.next(isOp("conversation"))).reset).toBe(true);

    again.ws.send(JSON.stringify({ op: "unsubscribe", sessionId: LIVE }));
    expect(SubscriptionFrame.parse(await again.next(isOp("subscription")))).toMatchObject({
      status: "ended",
    });
    again.ws.close();
  });

  it("refuses a fifth subscription on one socket and unknown sessions", async () => {
    const { socket } = await authed(api, token);
    const ids = [LIVE, ...["5", "6", "7"].map((d) => d.repeat(8) + LIVE.slice(8))];
    for (const sessionId of ids) {
      socket.ws.send(JSON.stringify({ op: "subscribe", sessionId, after: null }));
      expect(
        SubscriptionFrame.parse(await socket.next(isOp("subscription", sessionId))).status,
      ).toBe("active");
    }
    const fifth = `${"8".repeat(8)}${LIVE.slice(8)}`;
    socket.ws.send(JSON.stringify({ op: "subscribe", sessionId: fifth, after: null }));
    expect(SubscriptionFrame.parse(await socket.next(isOp("subscription", fifth)))).toEqual({
      op: "subscription",
      sessionId: fifth,
      status: "refused",
      reason: "too_many_subscriptions",
    });
    // Resubscribing one already held is not a fifth.
    socket.ws.send(JSON.stringify({ op: "subscribe", sessionId: LIVE, after: null }));
    expect(SubscriptionFrame.parse(await socket.next(isOp("subscription"))).status).toBe("active");

    const { socket: other } = await authed(api, token);
    other.ws.send(JSON.stringify({ op: "subscribe", sessionId: OUTSIDE, after: null }));
    expect(SubscriptionFrame.parse(await other.next(isOp("subscription", OUTSIDE)))).toEqual({
      op: "subscription",
      sessionId: OUTSIDE,
      status: "refused",
      reason: "session_not_found",
    });
    // Closing the socket ends its subscriptions.
    socket.ws.close();
    await socket.closed;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(api.conversationHub.subscribedSessions()).toEqual([]);
    other.ws.close();
  });

  it("keeps conversation content out of hub.db, the logs, the events and the replay buffer", async () => {
    const MARKER = "MARKER-c9f1e2-conversation";
    api.conversationSdk.set(LIVE, [userMessage(LIVE, `first ${MARKER}`)]);
    const events: unknown[] = [];
    api.bus.subscribe((event) => events.push(event));
    const page = await api.conversation.page(LIVE, { before: null, limit: 200 });
    expect(JSON.stringify(page)).toContain(MARKER);
    const { socket } = await authed(api, token);
    socket.ws.send(JSON.stringify({ op: "subscribe", sessionId: LIVE, after: null }));
    await socket.next(isOp("subscription"));
    expect(JSON.stringify(await socket.next(isOp("conversation")))).toContain(MARKER);
    api.conversationSdk.append(
      LIVE,
      assistantMessage(LIVE, [
        { type: "text", text: `reply ${MARKER}` },
        { type: "tool_use", id: "toolu_m", name: "Bash", input: { command: `echo ${MARKER}` } },
      ]),
    );
    // A hook carrying a transcript_path triggers the read (the path stays in memory).
    const transcriptPath = join(api.dir, "claude-projects", "-p", `${LIVE}.jsonl`);
    api.apply({
      kind: "hook",
      event: "Stop",
      meta: {
        hook_event_name: "Stop",
        session_id: LIVE,
        cwd: root,
        prompt_id: "p1",
        transcript_path: transcriptPath,
      },
      fields: ["hook_event_name", "session_id", "cwd", "prompt_id", "transcript_path"],
      pid: 100,
      at: { wall: Date.now(), mono: Date.now() },
    });
    api.conversationHub.changed(LIVE);
    expect(JSON.stringify(await socket.next(isOp("conversation")))).toContain(MARKER);
    socket.ws.close();
    await socket.closed;

    const stored = readdirSync(api.dir)
      .filter((name) => name.startsWith("hub.db"))
      .map((name) => readFileSync(join(api.dir, name)).toString("latin1"))
      .join("");
    expect(stored.length).toBeGreaterThan(0);
    expect(stored).not.toContain(MARKER);
    expect(stored).not.toContain(transcriptPath);
    expect(api.logLines.join("\n")).not.toContain(MARKER);
    expect(api.logLines.join("\n")).not.toContain(transcriptPath);
    expect(JSON.stringify(events)).not.toContain(MARKER);
    const ring = api.bus.resume(api.bus.epoch, 0);
    expect("events" in ring).toBe(true);
    expect(JSON.stringify(ring)).not.toContain(MARKER);
    expect(JSON.stringify(ring)).not.toContain(transcriptPath);
  });
});
