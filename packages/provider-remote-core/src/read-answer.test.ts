/**
 * FB-83 R4: the whole plugin over a fake other hub: its ops as the core calls them and its
 * events as the core takes them, both checked against the protocol's schemas.
 */
import type { PluginToCore, ProviderChannel } from "@agent-hub/contract/provider/v2";
import { EventSchemas, type OpName, OpSchemas } from "@agent-hub/contract/provider/v2";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { detailOfThere } from "./attention.ts";
import { commandIdOf } from "./call.ts";
import { createRemotePlugin } from "./plugin.ts";
import { joinForeign } from "./reads.ts";
import { chunksOf } from "./subagents.ts";
import { EPOCH_2, FakeHub, session, settle, testRecord } from "./test-support.ts";

const PROJECT = "prj_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const ROOT = "C:\\work\\shop";
const UUID = "0f9e2b1a-4c3d-4e5f-8a9b-1c2d3e4f5a6b";
const CODEX = "p.codex.abc";
const ATT = "att_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const ATT_2 = "att_01BX5ZZKBKACTAV9WEVGEMMVRZ";
const EPISODE = "epi_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const AT = "2026-12-22T09:59:00.000Z";

const project = () => ({
  projectId: PROJECT,
  rootPath: ROOT,
  name: "shop",
  color: "#FF8800",
  paletteIndex: 1,
  shape: "drop",
  ignoredFolders: [],
  active: true,
  createdAt: AT,
  updatedAt: AT,
});

const request = (extra: Record<string, unknown> = {}) => ({
  id: ATT,
  sessionId: UUID,
  projectId: PROJECT,
  agentId: null,
  kind: "permission",
  toolName: "Bash",
  toolUseId: null,
  state: "open",
  channel: "host",
  answerable: true,
  answerAt: null,
  openedAt: AT,
  resolvedAt: null,
  resolvedBy: null,
  decision: null,
  deviceName: null,
  ...extra,
});

const detail = (extra: Record<string, unknown> = {}) => ({
  title: "Run a command",
  description: null,
  inputText: "rm -rf build",
  cut: true,
  questions: [],
  suggestions: [],
  ...extra,
});

const subagent = (agentId: string, extra: Record<string, unknown> = {}) => ({
  sessionId: UUID,
  projectId: PROJECT,
  agentId,
  agentType: "worker",
  shape: "background",
  parentToolUseId: null,
  state: "silent",
  activity: { kind: "thinking", since: AT, tool: null },
  inTool: null,
  longRunning: false,
  startedAt: AT,
  endedAt: null,
  endReason: null,
  lastSignAt: AT,
  silentSince: AT,
  episode: null,
  ask: { possible: true, reason: null },
  ...extra,
});

/** Parsed JSON as the assertions read it. */
type Json = ReturnType<typeof JSON.parse>;

interface Emitted {
  ev: string;
  data: Json;
}

let hub: FakeHub;
let events: Emitted[];
let results: Map<number, Json>;
let send: (message: unknown) => void;
let nextId: number;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(new Date("2026-12-22T10:00:00.000Z"));
  hub = new FakeHub();
  hub.sessions = [session(UUID), session("codex:abc", { provider: "codex" })];
  hub.extra = { projects: [project()] };
  events = [];
  results = new Map();
  nextId = 1;
});

afterEach(async () => {
  await op("stop", { graceMs: 100 });
  vi.useRealTimers();
});

async function pass(ms: number, step = 1000): Promise<void> {
  for (let left = ms; left > 0; left -= step) {
    await vi.advanceTimersByTimeAsync(Math.min(left, step));
    await settle();
  }
}

async function start(): Promise<void> {
  const module = createRemotePlugin("pc", { fetch: hub.fetch, WebSocket: hub.WebSocket() });
  const channel: ProviderChannel = {
    send(message: PluginToCore) {
      if (message.t === "result") results.set(message.id, message);
      if (message.t !== "event") return;
      const schema = EventSchemas[message.ev as keyof typeof EventSchemas];
      const parsed = schema.safeParse(message.data);
      if (!parsed.success) throw new Error(`${message.ev}: ${parsed.error.message}`);
      events.push({ ev: message.ev, data: message.data });
    },
    onMessage(handler) {
      send = handler as (message: unknown) => void;
    },
  };
  module.connect(channel);
  send({
    t: "note",
    op: "welcome",
    args: { coreVersion: "0.2.9", options: await testRecord(), storage: {}, projects: [] },
  });
  await settle();
  await op("start", {});
  await settle(() => events.some((e) => e.ev === "link.changed" && e.data.link === "online"));
  await pass(1000);
}

/** One op as the core sends it; its value is checked against the protocol. */
async function op(name: OpName, args: unknown): Promise<Json> {
  const id = nextId++;
  send({ t: "op", id, op: name, args });
  await settle(() => results.has(id));
  const result = results.get(id);
  if (result.ok) {
    const value = result.value === undefined ? {} : result.value;
    return { ok: true, value: OpSchemas[name].value.parse(value) };
  }
  return result;
}

const note = async (name: string, args: unknown): Promise<void> => {
  send({ t: "note", op: name, args });
  await settle();
};

const of = (ev: string) => events.filter((e) => e.ev === ev).map((e) => e.data);
const clear = () => {
  events = [];
};

async function offline(): Promise<void> {
  hub.mode = "refused";
  hub.socket.drop(1006);
  await pass(40_000);
}

async function back(): Promise<void> {
  hub.mode = "up";
  await pass(70_000);
  await pass(2000);
}

/** The route of one request's detail, as the other hub answers it. */
const detailRoute =
  (summary = request(), body: unknown = detail()) =>
  (url: URL) =>
    url.pathname === `/api/v1/attention/${summary.id}`
      ? { status: 200, body: { summary, detail: body } }
      : undefined;

const commands = (name: string) =>
  hub.requests.filter((r) => r.path === `/api/v1/commands/${name}`).map((r) => r.body as Json);

const apiError = (status: number, code: string, details?: Record<string, unknown>) => ({
  status,
  body: { error: { code, message: "words of that computer", ...(details ? { details } : {}) } },
});

const resolvedEvent = (state: string, resolvedBy: string) =>
  hub.event("attention.resolved", {
    attention: request({ state, resolvedBy, resolvedAt: AT, answerable: false }),
  });

describe("the reads", () => {
  it("reads a page, a trace and a catch-up: ids both ways, cursors and times, no thumbnails", async () => {
    await start();
    hub.answer = (url) =>
      url.pathname.endsWith("/conversation")
        ? {
            status: 200,
            body: {
              sessionId: "codex:abc",
              agentId: null,
              items: [
                {
                  itemId: "1:0",
                  kind: "user_text",
                  at: AT,
                  agentId: null,
                  parentToolUseId: null,
                  cut: false,
                  text: "look",
                  attachments: [
                    {
                      uploadId: "upl_01ARZ3NDEKTSV4RRFFQ69G5FAV",
                      name: "a.png",
                      kind: "image",
                      bytes: 3,
                      expiresAt: AT,
                      expired: false,
                      preview: true,
                    },
                  ],
                },
              ],
              olderCursor: "older",
              headItemId: "1:0",
              live: true,
              truncated: false,
              session: { projectId: PROJECT, title: "there" },
              reset: true,
            },
          }
        : undefined;
    const page = await op("conversation.page", { sessionId: CODEX, after: "0:0", limit: 50 });
    expect(page.value).toMatchObject({
      sessionId: CODEX,
      agentId: null,
      olderCursor: "older",
      headItemId: "1:0",
      reset: true,
      items: [{ itemId: "1:0", at: AT, attachments: [{ preview: false, name: "a.png" }] }],
    });
    expect(page.value.session).toBeUndefined();
    expect(hub.requests.at(-1)).toMatchObject({
      path: "/api/v1/sessions/codex%3Aabc/conversation",
      search: "?limit=50&after=0%3A0",
    });
    await op("conversation.page", { sessionId: UUID, agentId: "a1", before: "c=1", limit: 10 });
    expect(hub.requests.at(-1)).toMatchObject({
      path: `/api/v1/sessions/${UUID}/subagents/a1/conversation`,
      search: "?limit=10&before=c%3D1",
    });
  });

  it("passes on who wrote a message and where the history starts (FB-113)", async () => {
    hub.skewMs = 3_600_000;
    await start();
    hub.answer = () => ({
      status: 200,
      body: {
        items: [
          {
            itemId: "1",
            kind: "user_text",
            author: "system",
            at: AT,
            agentId: null,
            parentToolUseId: null,
            cut: false,
          },
        ],
        olderCursor: null,
        headItemId: "1",
        live: true,
        truncated: false,
        historyStartsAt: AT,
      },
    });
    const page = await op("conversation.page", { sessionId: UUID, limit: 5 });
    expect(page.value.items[0].author).toBe("system");
    expect(Date.parse(AT) - Date.parse(page.value.historyStartsAt)).toBeGreaterThan(3_599_000);
  });

  it("shifts item times by the other computer's clock", async () => {
    hub.skewMs = 3_600_000;
    await start();
    hub.answer = () => ({
      status: 200,
      body: {
        items: [
          {
            itemId: "1",
            kind: "assistant_text",
            at: AT,
            agentId: null,
            parentToolUseId: null,
            cut: false,
          },
        ],
        olderCursor: null,
        headItemId: "1",
        live: true,
        truncated: false,
      },
    });
    const page = await op("conversation.page", { sessionId: UUID, limit: 5 });
    expect(Date.parse(AT) - Date.parse(page.value.items[0].at)).toBeGreaterThan(3_599_000);
  });

  it.each([
    [404, "session_not_found", "session_not_found"],
    [404, "subagent_not_found", "subagent_not_found"],
    [503, "transcript_unavailable", "transcript_unavailable"],
    [404, "transcript_missing", "transcript_missing"],
    [400, "bad_request", "bad_request"],
    [422, "unsupported", "unsupported"],
    [404, "project_not_found", "not_found"],
    [404, "not_found", "not_found"],
    [409, "session_not_live", "not_live"],
    [409, "session_live", "live"],
    [409, "session_not_working", "not_working"],
    [409, "channel_busy", "busy"],
    [503, "history_unavailable", "busy"],
    [409, "host_limit_reached", "limit"],
    [502, "channel_failed", "internal"],
  ])("maps %i %s to %s, without the other computer's words", async (status, code, mapped) => {
    await start();
    hub.answer = () => apiError(status, code);
    const result = await op("conversation.outline", { sessionId: UUID });
    expect(result).toMatchObject({ ok: false, code: mapped });
    expect(JSON.stringify(result)).not.toContain("words of that computer");
  });

  it("answers machine_offline in every op when the link is lost, or breaks on the way", async () => {
    await start();
    const ops: Array<[OpName, unknown]> = [
      ["conversation.page", { sessionId: UUID, limit: 5 }],
      ["conversation.outline", { sessionId: UUID }],
      ["history.list", { projectRoot: ROOT, limit: 5 }],
      ["commands.list", { sessionId: UUID }],
      ["commands.list", { projectRoot: ROOT }],
      ["models.list", { projectRoot: ROOT }],
      ["session.contextDetail", { sessionId: UUID }],
      ["subagent.ask", { sessionId: UUID, agentId: "a1" }],
      ["subagent.falseAlarm", { sessionId: UUID, agentId: "a1", episodeId: EPISODE, value: true }],
      ["attention.detail", { key: ATT, rev: "x" }],
    ];
    // Breaks on the way: the request was not answered.
    hub.answer = () => "lost";
    for (const [name, args] of ops.slice(0, 7)) {
      expect(await op(name, args), name).toMatchObject({
        ok: false,
        code: "busy",
        details: { reason: "machine_offline" },
      });
    }
    hub.answer = () => undefined;
    await offline();
    const before = hub.requests.length;
    for (const [name, args] of ops) {
      expect(await op(name, args), name).toMatchObject({ ok: false, code: "busy" });
    }
    expect((await op("attention.answer", { key: ATT, behavior: "allow" })).value).toEqual({
      failed: { why: "machine_offline" },
    });
    expect(hub.requests.length).toBe(before);
  });

  it("lists history of the machine's own root, by its project id there, with full cwds", async () => {
    await start();
    hub.answer = (url) =>
      url.pathname === `/api/v1/projects/${PROJECT}/history`
        ? {
            status: 200,
            body: {
              items: [
                {
                  sessionId: "codex:abc",
                  projectId: PROJECT,
                  title: "old",
                  relativeCwd: "api/v1",
                  state: "asleep",
                  removed: false,
                  lastActivityAt: AT,
                  createdAt: null,
                  origin: null,
                  gitBranch: "main",
                },
                {
                  sessionId: UUID,
                  projectId: PROJECT,
                  title: null,
                  relativeCwd: "",
                  state: "asleep",
                  removed: true,
                  live: true,
                  lastActivityAt: AT,
                  createdAt: null,
                  origin: null,
                  gitBranch: null,
                },
              ],
              nextCursor: "next",
            },
          }
        : undefined;
    const page = await op("history.list", { projectRoot: ROOT, cursor: "c", limit: 200 });
    expect(page.value).toEqual({
      items: [
        {
          sessionId: CODEX,
          cwd: "C:\\work\\shop\\api\\v1",
          title: "old",
          state: "asleep",
          lastActivityAt: AT,
          createdAt: null,
          gitBranch: "main",
        },
      ],
      nextCursor: "next",
    });
    expect(hub.requests.at(-1)?.search).toBe("?limit=200&cursor=c");
    const count = hub.requests.length;
    expect((await op("history.list", { projectRoot: "C:\\other", limit: 5 })).value).toEqual({
      items: [],
      nextCursor: null,
    });
    expect(hub.requests.length).toBe(count);
    expect(joinForeign("/Users/me/app/", "a/b")).toBe("/Users/me/app/a/b");
  });

  it("lists commands and models without saying the folder is trusted, and offers no launch", async () => {
    await start();
    hub.answer = (url) => ({
      status: 200,
      body: url.pathname.endsWith("models")
        ? { source: "listing", fetchedAt: AT, models: [], defaultEffort: null }
        : { source: "listing", fetchedAt: AT, commands: [] },
    });
    await op("commands.list", { projectRoot: ROOT, refresh: true, trusted: true });
    expect(hub.requests.at(-1)).toMatchObject({
      path: `/api/v1/projects/${PROJECT}/commands`,
      search: "?refresh=1",
    });
    await op("models.list", { projectRoot: ROOT });
    expect(hub.requests.at(-1)?.path).toBe(`/api/v1/projects/${PROJECT}/models`);
    expect((await op("launch.describe", { projectRoot: ROOT })).value).toEqual({
      available: false,
      reasonCode: "machine_outdated",
      options: [],
    });
  });

  it("reads the first agent's lists where the other hub has no Claude", async () => {
    hub.extra = {
      projects: [project()],
      providers: [
        {
          id: "codex",
          name: "codex",
          version: "1",
          state: "on",
          capabilities: { models: { effort: true } },
          texts: {},
          notices: [],
        },
      ],
    };
    await start();
    hub.answer = () => ({
      status: 200,
      body: { source: "listing", fetchedAt: AT, models: [], defaultEffort: null },
    });
    await op("models.list", { projectRoot: ROOT });
    expect(hub.requests.at(-1)?.search).toBe("?provider=codex");
  });

  it("reads the lists of the agent that is named, or of the session's own", async () => {
    const info = (id: string, capabilities: Record<string, unknown>) => ({
      id,
      name: id,
      version: "1",
      state: "on",
      capabilities,
      texts: {},
      notices: [],
    });
    const full = { commands: true, models: { effort: true } };
    hub.extra = {
      projects: [project()],
      providers: [info("claude", full), info("codex", full), info("bare", {})],
    };
    await start();
    hub.answer = (url) => ({
      status: 200,
      body: url.pathname.endsWith("models")
        ? { source: "listing", fetchedAt: AT, models: [], defaultEffort: null }
        : { source: "listing", fetchedAt: AT, commands: [] },
    });
    const asked = async (name: "models.list" | "commands.list", args: object) => {
      const before = hub.requests.length;
      const answer = await op(name, { projectRoot: ROOT, ...args });
      return { answer, search: hub.requests.slice(before).at(-1)?.search };
    };
    expect((await asked("models.list", {})).search).toBe("");
    expect((await asked("models.list", { agent: "codex" })).search).toBe("?provider=codex");
    // From the mirror, and from the id of a session the other hub lists no more.
    expect((await asked("models.list", { sessionId: CODEX })).search).toBe("?provider=codex");
    expect((await asked("models.list", { sessionId: UUID })).search).toBe("?provider=claude");
    expect((await asked("models.list", { sessionId: "p.codex.gone" })).search).toBe(
      "?provider=codex",
    );
    expect((await asked("commands.list", { agent: "codex" })).search).toBe("?provider=codex");
    expect((await asked("commands.list", { forSessionId: CODEX })).search).toBe("?provider=codex");
    // An agent known to have no list is not asked.
    for (const name of ["models.list", "commands.list"] as const) {
      const none = await asked(name, { agent: "bare" });
      expect(none.search).toBeUndefined();
      expect(none.answer.value.source).toBe("none");
    }
  });

  it("gives the context breakdown, or none", async () => {
    await start();
    const categories = [{ id: "p", label: "Prompt", tokens: 5, kind: "used" }];
    hub.answer = () => ({ status: 200, body: { categories } });
    expect((await op("session.contextDetail", { sessionId: UUID })).value).toEqual({ categories });
    hub.answer = () => apiError(404, "not_found");
    // An op that returns null comes back with no value in the envelope.
    send({ t: "op", id: 900, op: "session.contextDetail", args: { sessionId: UUID } });
    await settle(() => results.has(900));
    expect(results.get(900)).toMatchObject({ ok: true, value: null });
  });
});

describe("live conversations", () => {
  const subscribed = () => hub.socket.sent.filter((f) => f.op === "subscribe");

  it("subscribes at most four sessions from their heads, frees a place, and only nudges", async () => {
    const ids = [1, 2, 3, 4, 5].map((n) => `00000000-0000-0000-0000-00000000000${n}`);
    hub.sessions = ids.map((id) => session(id));
    await start();
    hub.answer = (url) => ({ status: 200, body: { headItemId: `head-${url.pathname.length}` } });
    for (const sessionId of ids) await note("conversation.watch", { sessionId, on: true });
    expect(subscribed().map((f) => f.sessionId)).toEqual(ids.slice(0, 4));
    expect(subscribed()[0]?.after).toMatch(/^head-/);
    hub.socket.push({
      op: "conversation",
      sessionId: ids[0],
      items: [],
      headItemId: "9",
      reset: false,
    });
    hub.socket.push({
      op: "conversation",
      sessionId: ids[0],
      items: [],
      headItemId: null,
      reset: true,
    });
    // Not watched from here: nothing.
    hub.socket.push({
      op: "conversation",
      sessionId: UUID,
      items: [],
      headItemId: "9",
      reset: false,
    });
    await settle();
    expect(of("conversation.changed")).toEqual([
      { sessionId: ids[0] },
      { sessionId: ids[0], reset: true },
    ]);
    await note("conversation.watch", { sessionId: ids[1], on: false });
    expect(hub.socket.sent.at(-2)).toEqual({ op: "unsubscribe", sessionId: ids[1] });
    expect(subscribed().map((f) => f.sessionId)).toEqual(ids);
  });

  it("does not call the first catch-up of an empty conversation a rewrite", async () => {
    await start();
    hub.answer = () => ({ status: 200, body: { headItemId: null } });
    await note("conversation.watch", { sessionId: UUID, on: true });
    hub.socket.push({
      op: "conversation",
      sessionId: UUID,
      items: [],
      headItemId: "1",
      reset: true,
    });
    await settle();
    expect(of("conversation.changed")).toEqual([{ sessionId: UUID }]);
  });

  it("subscribes again on a new socket, also after a silent sign-in", async () => {
    await start();
    hub.answer = () => ({ status: 200, body: { headItemId: "h" } });
    await note("conversation.watch", { sessionId: UUID, on: true });
    const first = hub.socket;
    hub.socket.drop(4401);
    await pass(2000);
    expect(hub.socket).not.toBe(first);
    expect(subscribed()).toHaveLength(1);
  });
});

describe("requests", () => {
  const openRequest = async (summary = request()) => {
    hub.extra = { projects: [project()], attention: [summary] };
    await start();
  };

  it("opens them on demand, after their session, under a rev of id and opening time", async () => {
    await openRequest();
    expect(of("attention.open")).toEqual([
      {
        key: ATT,
        sessionId: UUID,
        kind: "permission",
        toolName: "Bash",
        answerable: true,
        answerAtCode: null,
        rev: ATT,
        onDemand: true,
      },
    ]);
    const batch = events.findIndex((e) => e.ev === "session.batch");
    expect(events.findIndex((e) => e.ev === "attention.open")).toBeGreaterThan(batch);
    // One that opens later, and one the computer itself cannot take an answer for.
    clear();
    hub.event("attention.opened", {
      attention: request({
        id: ATT_2,
        sessionId: "codex:abc",
        answerable: false,
        channel: "none",
        answerAt: "terminal",
      }),
    });
    await settle();
    expect(of("attention.open")).toMatchObject([
      { key: ATT_2, sessionId: CODEX, answerable: false, answerAtCode: "there.terminal" },
    ]);
  });

  it("reads the detail for that rev only, says it was cut, and keeps the title", async () => {
    await openRequest();
    hub.answer = detailRoute();
    const rev = ATT;
    expect((await op("attention.detail", { key: ATT, rev })).value).toEqual({
      detail: {
        inputText: "rm -rf build",
        cut: true,
        title: "Run a command",
        description: null,
        questions: [],
        suggestions: [],
      },
    });
    expect((await op("attention.detail", { key: ATT, rev: "other" })).value).toEqual({
      gone: true,
    });
    hub.answer = detailRoute(request({ state: "gone" }));
    expect((await op("attention.detail", { key: ATT, rev })).value).toEqual({ gone: true });
    hub.answer = () => apiError(503, "channel_failed");
    expect(await op("attention.detail", { key: ATT, rev })).toMatchObject({ ok: false });
    expect(detailOfThere({ ...detail(), questions: [] }).suggestions).toEqual([]);
  });

  it("sends an answer as a command made of the request and the answer", async () => {
    await openRequest();
    const rev = ATT;
    hub.answer = () => "lost";
    const args = { key: ATT, behavior: "deny", message: "no", rev };
    expect((await op("attention.answer", args)).value).toEqual({
      failed: { why: "unknown_outcome" },
    });
    expect((await op("attention.answer", args)).value).toEqual({
      failed: { why: "unknown_outcome" },
    });
    await op("attention.answer", { ...args, message: "never" });
    const sent = commands("attention.answer");
    expect(sent[0]).toEqual({
      commandId: expect.stringMatching(/^cmd_[0-7][0-9A-HJKMNP-TV-Z]{25}$/),
      attentionId: ATT,
      behavior: "deny",
      message: "no",
    });
    expect(sent[1]).toEqual(sent[0]);
    expect(sent[2].commandId).not.toBe(sent[0].commandId);
    hub.answer = () => ({ status: 200, body: { status: "accepted" } });
    expect((await op("attention.answer", args)).value).toEqual({});
    expect(commands("attention.answer").at(-1).commandId).toBe(sent[0].commandId);
  });

  it("keeps one card when it opens again there, and answers that opening with a new command", async () => {
    await openRequest();
    clear();
    const args = { key: ATT, behavior: "allow", rev: ATT };
    hub.answer = () => "lost";
    await op("attention.answer", args);
    // The other hub restarted: the same request, opened anew under its id.
    hub.event("attention.opened", {
      attention: request({ openedAt: "2026-12-22T10:00:00.000Z" }),
    });
    await settle();
    expect(of("attention.open")).toEqual([]);
    await op("attention.answer", args);
    const [first, second] = commands("attention.answer");
    expect(second.commandId).not.toBe(first.commandId);
  });

  it("makes a new command of the same answer after a definite refusal", async () => {
    await openRequest();
    const args = { key: ATT, behavior: "allow", rev: ATT };
    hub.answer = () => apiError(502, "channel_failed");
    expect((await op("attention.answer", args)).value).toEqual({
      failed: { why: "channel_failed" },
    });
    await op("attention.answer", args);
    const [first, second] = commands("attention.answer");
    expect(second.commandId).not.toBe(first.commandId);
    expect(commandIdOf(new Uint8Array(32))).toBe(`cmd_${"0".repeat(26)}`);
  });

  it("does not deliver an answer meant for other content", async () => {
    await openRequest();
    const result = await op("attention.answer", { key: ATT, behavior: "allow", rev: "old" });
    expect(result).toMatchObject({ ok: false, code: "bad_request" });
    expect(commands("attention.answer")).toEqual([]);
  });

  it("reads 409 as gone, saying first that it was answered there", async () => {
    await openRequest();
    hub.answer = () =>
      apiError(409, "already_resolved", { state: "answered_elsewhere", resolvedBy: "elsewhere" });
    clear();
    const result = await op("attention.answer", {
      key: ATT,
      behavior: "allow",
      rev: ATT,
    });
    expect(result.value).toEqual({ gone: { code: "already_resolved", resolvedBy: "elsewhere" } });
    expect(of("attention.resolved")).toEqual([{ key: ATT, by: "elsewhere" }]);
  });

  it("passes a refusal of the answer on as one, with no words of the other computer", async () => {
    await openRequest();
    hub.answer = () => apiError(422, "not_answerable", { answerAt: "terminal" });
    const result = await op("attention.answer", {
      key: ATT,
      behavior: "allow",
      rev: ATT,
    });
    expect(result).toMatchObject({
      ok: false,
      code: "refused",
      details: { status: 422, code: "not_answerable", details: { answerAt: "terminal" } },
    });
    expect(JSON.stringify(result)).not.toContain("words of that computer");
  });

  it.each([
    ["answered_elsewhere", "elsewhere"],
    ["gone", "gone"],
  ])("an unknown outcome resolves later as %s", async (state, by) => {
    await openRequest();
    hub.answer = () => "lost";
    await op("attention.answer", { key: ATT, behavior: "allow", rev: ATT });
    clear();
    resolvedEvent(state, "elsewhere");
    await settle();
    expect(of("attention.resolved")).toEqual([{ key: ATT, by }]);
  });

  it("keeps them while the computer is away, not answerable, and answerable again on return", async () => {
    await openRequest();
    clear();
    hub.mode = "refused";
    hub.socket.drop(1006);
    await pass(20_000);
    // A short loss changes nothing.
    expect(of("attention.update")).toEqual([]);
    await pass(20_000);
    expect(of("attention.update")).toEqual([
      { key: ATT, answerable: false, answerAtCode: "machine_offline" },
    ]);
    // The core hears of the loss before the sessions fall asleep.
    const at = (ev: string) => events.findIndex((e) => e.ev === ev);
    expect(at("link.changed")).toBeLessThan(at("session.batch"));
    expect(of("attention.resolved")).toEqual([]);
    clear();
    await back();
    expect(of("attention.open")).toMatchObject([
      { key: ATT, answerable: true, answerAtCode: null, rev: ATT },
    ]);
    expect(at("attention.open")).toBeGreaterThan(at("session.batch"));
  });

  it.each([
    ["answered_in_hub", { status: 200, state: "answered_in_hub" }, "elsewhere"],
    ["gone", { status: 200, state: "gone" }, "gone"],
    ["unknown there", { status: 404, state: "" }, "gone"],
  ])("resolves on return what ended meanwhile: %s", async (_name, there, by) => {
    await openRequest();
    await offline();
    hub.meta = { ...hub.meta, epoch: EPOCH_2 };
    hub.extra = { projects: [project()], attention: [] };
    hub.answer = () =>
      there.status === 200
        ? { status: 200, body: { summary: request({ state: there.state }), detail: null } }
        : apiError(404, "attention_not_found");
    clear();
    await back();
    expect(of("attention.resolved")).toEqual([{ key: ATT, by }]);
  });

  it("asks again when the end of a request could not be read", async () => {
    await openRequest();
    await offline();
    hub.meta = { ...hub.meta, epoch: EPOCH_2 };
    hub.extra = { projects: [project()], attention: [] };
    hub.answer = () => apiError(500, "internal");
    clear();
    await back();
    expect(of("attention.resolved")).toEqual([]);
    hub.answer = () => ({
      status: 200,
      body: { summary: request({ state: "gone" }), detail: null },
    });
    await pass(6000);
    expect(of("attention.resolved")).toEqual([{ key: ATT, by: "gone" }]);
  });

  it("never takes a request the mirror cannot read for an answered one", async () => {
    await openRequest();
    clear();
    // The same request, in a shape of a newer hub: the mirror leaves it out.
    const unreadable = { ...request(), openedAt: 17 };
    hub.meta = { ...hub.meta, epoch: EPOCH_2 };
    hub.extra = { projects: [project()], attention: [unreadable] };
    hub.answer = detailRoute();
    await offline();
    await back();
    expect(of("attention.resolved")).toEqual([]);
    // Not left as unreachable.
    const last = events.filter((e) => e.ev.startsWith("attention.")).at(-1);
    expect(last?.data).toMatchObject({ key: ATT, answerable: true, answerAtCode: null });
    const rev = ATT;
    expect((await op("attention.detail", { key: ATT, rev })).value).toMatchObject({
      detail: { inputText: "rm -rf build" },
    });
    const sent = detailRoute();
    hub.answer = (url) => sent(url) ?? { status: 200, body: { status: "accepted" } };
    expect((await op("attention.answer", { key: ATT, behavior: "allow", rev })).value).toEqual({});
    expect(commands("attention.answer")).toHaveLength(1);
  });

  it("notices the end of a request that the mirror cannot read", async () => {
    await openRequest();
    hub.extra = { projects: [project()], attention: [{ ...request(), openedAt: 17 }] };
    hub.meta = { ...hub.meta, epoch: EPOCH_2 };
    hub.answer = detailRoute();
    await offline();
    await back();
    clear();
    hub.answer = detailRoute(request({ state: "answered_elsewhere" }), null);
    await pass(6000);
    expect(of("attention.resolved")).toEqual([{ key: ATT, by: "elsewhere" }]);
  });

  it("keeps a request whose end it cannot understand", async () => {
    await openRequest();
    await offline();
    hub.meta = { ...hub.meta, epoch: EPOCH_2 };
    hub.extra = { projects: [project()], attention: [] };
    hub.answer = () => ({ status: 200, body: { unexpected: true } });
    clear();
    await back();
    await pass(12_000);
    expect(of("attention.resolved")).toEqual([]);
  });

  const attId = (n: number) => `att_01ARZ3NDEKTSV4RRFFQ69G${1000 + n}`;

  it("shows as many as the core takes, and the rest as places become free", async () => {
    await openRequest();
    clear();
    const ids = Array.from({ length: 150 }, (_, n) => attId(n));
    for (const id of ids) hub.event("attention.opened", { attention: request({ id }) });
    await pass(11_000);
    // With the one that was open before: 100.
    expect(of("attention.open").map((e) => e.key)).toEqual(ids.slice(0, 99));
    for (const id of [ATT, ...ids.slice(0, 50)]) {
      hub.event("attention.resolved", { attention: request({ id, state: "gone" }) });
    }
    await pass(11_000);
    expect(of("attention.open").map((e) => e.key)).toEqual(ids);
  });

  it("holds a burst back below the flood limit, and says only how it ended", async () => {
    await openRequest();
    clear();
    for (let n = 0; n < 1000; n += 1) {
      hub.event("attention.updated", { attention: request({ answerable: n % 2 === 1 }) });
    }
    await settle();
    // 200 in 10 s, and the one that opened.
    expect(of("attention.update")).toHaveLength(199);
    await pass(11_000);
    expect(of("attention.update")).toHaveLength(200);
    expect(of("attention.update").at(-1)).toMatchObject({ key: ATT, answerable: true });
  });

  it("answers while six slow reads take every place", async () => {
    await openRequest();
    hub.slow = (path) => path.endsWith("/conversation");
    for (let n = 0; n < 6; n += 1) {
      void op("conversation.page", { sessionId: UUID, agentId: `a${n}`, limit: 5 }).catch(() => {});
    }
    await settle();
    expect(hub.held).toHaveLength(6);
    hub.answer = () => ({ status: 200, body: { status: "accepted" } });
    const result = await op("attention.answer", { key: ATT, behavior: "allow", rev: ATT });
    expect(result.value).toEqual({});
    for (const release of hub.held) release();
    await settle();
  });

  it("still tells the core of the end of a request answered from here", async () => {
    // The core may have given up on the op just before it succeeded.
    await openRequest();
    hub.answer = () => ({ status: 200, body: { status: "accepted" } });
    clear();
    await op("attention.answer", { key: ATT, behavior: "allow", rev: ATT });
    expect(of("attention.resolved")).toEqual([]);
    resolvedEvent("answered_in_hub", "hub");
    await settle();
    expect(of("attention.resolved")).toEqual([{ key: ATT, by: "elsewhere" }]);
  });

  it("keeps the count of refused tries when another request ends", async () => {
    await openRequest();
    const args = { key: ATT, behavior: "allow", rev: ATT };
    hub.answer = () => apiError(502, "channel_failed");
    await op("attention.answer", args);
    hub.event("attention.resolved", { attention: request({ id: ATT_2, state: "gone" }) });
    await settle();
    await op("attention.answer", args);
    const [first, second] = commands("attention.answer");
    expect(second.commandId).not.toBe(first.commandId);
  });

  it("shows where a title or a description was cut, and offers no grant it cannot say in full", () => {
    const long = "x".repeat(5000);
    const shown = detailOfThere({
      ...detail({ title: long, description: long }),
      questions: [],
      suggestions: [
        { suggestionId: "s", label: long, scope: "rules", subject: long },
        { suggestionId: "t", label: "x".repeat(4000), scope: "rules", subject: "y" },
      ],
    });
    expect(shown.suggestions).toEqual([
      { suggestionId: "t", label: "x".repeat(4000), scope: "rules", subject: "y" },
    ]);
    for (const [text, max] of [
      [shown.title, 1000],
      [shown.description, 4000],
    ] as const) {
      expect(text).toHaveLength(max);
      expect(text?.endsWith("…")).toBe(true);
    }
  });
});

describe("subagents", () => {
  const withSubagents = async (list: unknown[]) => {
    hub.extra = { projects: [project()], subagents: list };
    await start();
  };

  it("reports a session's list after the session, again only on a change", async () => {
    await withSubagents([subagent("a1")]);
    expect(of("subagent.report")).toMatchObject([
      { sessionId: UUID, complete: true, summaries: [{ agentId: "a1", ask: { possible: true } }] },
    ]);
    expect(of("subagent.report")[0].summaries[0]).not.toHaveProperty("projectId");
    const batch = events.findIndex((e) => e.ev === "session.batch");
    expect(events.findIndex((e) => e.ev === "subagent.report")).toBeGreaterThan(batch);
    clear();
    hub.event("subagent.updated", { subagent: subagent("a1") });
    await pass(1000);
    expect(of("subagent.report")).toEqual([]);
    hub.event("subagent.updated", { subagent: subagent("a1", { state: "running" }) });
    await pass(1000);
    expect(of("subagent.report")).toMatchObject([{ summaries: [{ state: "running" }] }]);
  });

  it("sends them again after the computer was away", async () => {
    await withSubagents([subagent("a1")]);
    await offline();
    clear();
    await back();
    expect(of("subagent.report")).toMatchObject([{ sessionId: UUID, complete: true }]);
  });

  it("splits a large list: the first part replaces, the rest add", () => {
    const item = (n: number, pad = 0) => ({ agentId: `a${n}`, pad: "x".repeat(pad) }) as never;
    const many = Array.from({ length: 1001 }, (_, n) => item(n));
    expect(chunksOf(many).map((c) => c.length)).toEqual([500, 500, 1]);
    const heavy = Array.from({ length: 5 }, (_, n) => item(n, 90 * 1024));
    expect(chunksOf(heavy).map((c) => c.length)).toEqual([2, 2, 1]);
    expect(chunksOf([])).toEqual([[]]);
  });

  it("gives every session its turn when there is more to say than fits", async () => {
    const ids = Array.from({ length: 350 }, (_, n) => `s${n}`);
    hub.sessions = ids.map((id) => session(id));
    await withSubagents(ids.map((sessionId) => subagent("a1", { sessionId })));
    await pass(11_000);
    clear();
    // All of them change all the time, and 300 reports fit into 10 s.
    for (let round = 0; round < 24; round += 1) {
      const lastSignAt = new Date().toISOString();
      for (const sessionId of ids) {
        hub.event("subagent.updated", { subagent: subagent("a1", { sessionId, lastSignAt }) });
      }
      await pass(1000);
    }
    const told = new Set(of("subagent.report").map((report) => report.sessionId));
    expect(told.size).toBe(350);
  });

  it("splits a real report into complete true, then false", async () => {
    await withSubagents(Array.from({ length: 501 }, (_, n) => subagent(`a${n}`)));
    const reports = of("subagent.report");
    expect(reports.map((r) => r.complete)).toEqual([true, false]);
    expect(reports[0].summaries.length + reports[1].summaries.length).toBe(501);
  });

  it("passes the ask and the false alarm on, and keeps a refusal free of words", async () => {
    await withSubagents([subagent("a1")]);
    hub.answer = () => ({
      status: 200,
      body: { status: "accepted", result: { delivery: "host", messageId: "m1" } },
    });
    expect((await op("subagent.ask", { sessionId: CODEX, agentId: "a1" })).value).toEqual({
      delivery: "host",
      messageId: "m1",
    });
    expect(commands("subagents.askStatus")[0]).toMatchObject({
      sessionId: "codex:abc",
      agentId: "a1",
    });
    await op("subagent.falseAlarm", {
      sessionId: UUID,
      agentId: "a1",
      episodeId: EPISODE,
      value: true,
    });
    expect(commands("subagents.markFalseAlarm")[0]).toMatchObject({
      sessionId: UUID,
      episodeId: EPISODE,
      falseAlarm: true,
    });
    hub.answer = () => apiError(409, "channel_busy", { text: "secret" });
    const refused = await op("subagent.ask", { sessionId: UUID, agentId: "a1" });
    expect(refused).toMatchObject({
      code: "refused",
      details: { status: 409, code: "channel_busy" },
    });
    expect(JSON.stringify(refused)).not.toMatch(/words of that computer|secret/);
  });
});

describe("usage", () => {
  const snapshot = {
    panel: { title: "Claude", sections: [] },
    fetchedAt: AT,
    refreshable: true,
  };

  it("shows what the other computer has cached, and refreshes its Claude usage", async () => {
    hub.extra = {
      projects: [project()],
      providers: [
        {
          id: "claude",
          name: "Claude",
          version: "1",
          state: "on",
          capabilities: { sessions: true, usage: true },
          texts: {},
          notices: [],
        },
      ],
    };
    hub.answer = (url) =>
      url.pathname === "/api/v1/providers/claude/usage"
        ? { status: 200, body: snapshot }
        : url.pathname === "/api/v1/commands/providers.refreshUsage"
          ? { status: 200, body: { result: { usage: snapshot } } }
          : undefined;
    await start();
    expect(of("usage.updated")).toEqual([snapshot]);
    expect((await op("usage.refresh", {})).value).toEqual(snapshot);
    expect(commands("providers.refreshUsage")[0]).toMatchObject({ provider: "claude" });
    clear();
    hub.event("provider.usage", { provider: "claude", usage: snapshot });
    await settle();
    expect(of("usage.updated")).toEqual([snapshot]);
  });
});
