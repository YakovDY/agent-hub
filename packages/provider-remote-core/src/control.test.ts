/**
 * FB-83 R5: the control ops of the whole plugin over a fake other hub. Above all: a command is
 * never sent under a second id, and one whose bytes left is never reported as not delivered.
 */
import type { PluginToCore, ProviderChannel } from "@agent-hub/contract/provider/v2";
import { EventSchemas, type OpName, OpSchemas } from "@agent-hub/contract/provider/v2";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRemotePlugin } from "./plugin.ts";
import { FakeHub, session, settle, testRecord } from "./test-support.ts";

const PROJECT = "prj_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const ROOT = "C:\\work\\shop";
const UUID = "0f9e2b1a-4c3d-4e5f-8a9b-1c2d3e4f5a6b";
const NEW_ID = "1f9e2b1a-4c3d-4e5f-8a9b-1c2d3e4f5a6b";
const COMMAND = "cmd_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const AT = "2026-12-22T09:59:00.000Z";
const SEND = "/api/v1/commands/sessions.sendMessage";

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

const steer = {
  message: true,
  interrupt: true,
  continue: false,
  stop: true,
  takeOver: false,
  model: true,
  effort: true,
  settingsReason: null,
  reason: null,
};

type Json = ReturnType<typeof JSON.parse>;

let hub: FakeHub;
let events: Array<{ ev: string; data: Json }>;
let results: Map<number, Json>;
let send: (message: unknown) => void;
let nextId: number;
/** `drop`: the request never arrives (the fetch fails, the hub sees nothing). */
let drop: (path: string) => boolean;
/** Holds a request back until it resolves. */
let hold: (path: string) => Promise<void> | undefined;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(new Date("2026-12-22T10:00:00.000Z"));
  hub = new FakeHub();
  hub.meta.features = ["core-link-1", "core-control-1"];
  hub.sessions = [session(UUID, { steer })];
  hub.extra = { projects: [project()] };
  events = [];
  results = new Map();
  nextId = 1;
  drop = () => false;
  hold = () => undefined;
});

afterEach(async () => {
  await op("stop", { graceMs: 100 });
  vi.useRealTimers();
});

async function pass(ms: number, step = 500): Promise<void> {
  for (let left = ms; left > 0; left -= step) {
    await vi.advanceTimersByTimeAsync(Math.min(left, step));
    await settle();
  }
}

async function start(): Promise<void> {
  const fetchFn: typeof fetch = async (input, init) => {
    if (drop(new URL(String(input)).pathname)) throw new TypeError("fetch failed");
    // As a real fetch: a request that is given up rejects, whatever the other side still does.
    const given = new Promise<never>((_, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
    });
    const held = hold(new URL(String(input)).pathname);
    if (held) await Promise.race([held, given]);
    return Promise.race([hub.fetch(input, init), given]);
  };
  const module = createRemotePlugin("pc", { fetch: fetchFn, WebSocket: hub.WebSocket() });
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
    args: { coreVersion: "0.3.2", options: await testRecord(), storage: {}, projects: [] },
  });
  await settle();
  await op("start", {});
  await settle(() => events.some((e) => e.ev === "link.changed" && e.data.link === "online"));
  await pass(1000);
}

/** Sends an op; `done` reads its result, checked against the protocol. */
function begin(name: OpName, args: unknown) {
  const id = nextId++;
  send({ t: "op", id, op: name, args });
  return {
    answered: () => results.has(id),
    async done(): Promise<Json> {
      await settle(() => results.has(id));
      const result = results.get(id);
      if (!result.ok) return result;
      return { ok: true, value: OpSchemas[name].value.parse(result.value ?? {}) };
    },
  };
}
const op = (name: OpName, args: unknown) => begin(name, args).done();

const message = (extra: Record<string, unknown> = {}) => ({
  sessionId: UUID,
  text: "hello",
  attachments: [],
  origin: "user",
  hubMessageId: "msg_1",
  commandId: COMMAND,
  ...extra,
});
const bodies = (path = SEND) =>
  hub.requests.filter((r) => r.path === path).map((r) => r.body as Json);
const accepted = (result: unknown) => ({
  status: 200,
  body: { commandId: COMMAND, status: "accepted", result },
});
const delivered = () => accepted({ delivery: "host", messageId: "msg_there" });
const refusedThere = (status: number, code: string, details?: Record<string, unknown>) => ({
  status,
  body: {
    commandId: COMMAND,
    status: "rejected",
    error: { code, message: "words of that computer", ...(details ? { details } : {}) },
  },
});
/** What the core is told: a refusal's status and code. */
const told = (result: Json) => [result.code, result.details?.status, result.details?.code];
const UNKNOWN = ["refused", 502, "unknown_outcome"];
const UNREACHABLE = ["refused", 502, "machine_unreachable"];

const commandAnswers = (...answers: Array<ReturnType<typeof delivered> | "lost" | object>) => {
  let next = 0;
  hub.answer = (url) => {
    if (!url.pathname.startsWith("/api/v1/commands/")) return undefined;
    const answer = answers[Math.min(next, answers.length - 1)];
    next += 1;
    return answer as ReturnType<typeof delivered>;
  };
};

async function goOffline(): Promise<void> {
  hub.mode = "refused";
  hub.socket.drop(1006);
  await pass(40_000, 5000);
}

describe("a command passed on", () => {
  it("goes under the core's command id, once, with only the user's text", async () => {
    await start();
    commandAnswers(delivered());
    expect(await op("session.message", message())).toEqual({
      ok: true,
      value: { delivery: "host", messageId: "msg_there" },
    });
    expect(bodies()).toEqual([{ commandId: COMMAND, sessionId: UUID, text: "hello" }]);
  });

  it("FB-120: passes on the agent's own id of the message, when that hub sends it", async () => {
    await start();
    commandAnswers(accepted({ delivery: "host", messageId: "msg_there", agentMessageId: UUID }));
    expect((await op("session.message", message())).value).toEqual({
      delivery: "host",
      messageId: "msg_there",
      agentMessageId: UUID,
    });
  });

  it("is repeated under the same id and body when the answer is lost", async () => {
    await start();
    commandAnswers("lost", delivered());
    const call = begin("session.message", message());
    await pass(2000);
    expect((await call.done()).ok).toBe(true);
    expect(bodies()).toHaveLength(2);
    expect(bodies()[1]).toEqual(bodies()[0]);
  });

  it("is unknown, never undelivered, when no answer comes back in time", async () => {
    await start();
    commandAnswers("lost");
    const call = begin("session.message", message());
    await pass(12_000);
    expect(call.answered()).toBe(false);
    await pass(2000);
    expect(told(await call.done())).toEqual(UNKNOWN);
    const count = bodies().length;
    expect(new Set(bodies().map((body) => body.commandId))).toEqual(new Set([COMMAND]));
    // Nothing is queued: after the deadline nothing more leaves.
    await pass(30_000, 5000);
    expect(bodies()).toHaveLength(count);
  });

  it("is unknown when the request itself may have been dropped", async () => {
    await start();
    drop = (path) => path === SEND;
    const call = begin("session.message", message());
    await pass(14_000);
    expect(told(await call.done())).toEqual(UNKNOWN);
    expect(bodies()).toHaveLength(0);
  });

  it("is unknown when the answer comes after the deadline, and is not sent again", async () => {
    await start();
    commandAnswers(delivered());
    hub.slow = (path) => path === SEND;
    const call = begin("session.message", message());
    await pass(14_000);
    expect(told(await call.done())).toEqual(UNKNOWN);
    for (const release of hub.held) release();
    await pass(5000);
    expect(bodies()).toHaveLength(1);
  });

  it("is not sent at all while the computer is away", async () => {
    await start();
    await goOffline();
    const result = await op("session.message", message());
    expect(told(result)).toEqual(UNREACHABLE);
    expect(result.details.details).toEqual({ reason: "machine_offline" });
    expect(bodies()).toHaveLength(0);
  });

  it("waits for a lost link and repeats when it is back", async () => {
    await start();
    commandAnswers("lost", delivered());
    const call = begin("session.message", message());
    await settle(() => bodies().length === 1);
    hub.mode = "refused";
    hub.socket.drop(1006);
    await pass(3000);
    expect(call.answered()).toBe(false);
    hub.mode = "up";
    await pass(8000);
    expect((await call.done()).ok).toBe(true);
    expect(bodies()).toHaveLength(2);
  });

  it("asks again when the link is back while the old connection still hangs", async () => {
    await start();
    commandAnswers(delivered());
    let first = true;
    hold = (path) => {
      if (path !== SEND || !first) return undefined;
      first = false;
      return new Promise<void>(() => {});
    };
    const call = begin("session.message", message());
    await settle(() => !first);
    hub.socket.drop(1006);
    await pass(4000);
    expect(call.answered()).toBe(true);
    expect((await call.done()).ok).toBe(true);
    expect(bodies()).toHaveLength(1);
  });

  it("is over at its deadline although a sign-in hangs, and is not sent after it", async () => {
    await start();
    // The other core forgot the token: the first command is turned away and signs in again.
    hub.tokens.clear();
    hold = (path) =>
      path.startsWith("/api/v1/auth/")
        ? new Promise<void>((resolve) => setTimeout(resolve, 8000))
        : undefined;
    const first = begin("session.interrupt", { sessionId: UUID });
    await pass(1000);
    const call = begin("session.message", message());
    await pass(13_500);
    expect(call.answered()).toBe(true);
    expect(told(await call.done())).toEqual(UNREACHABLE);
    await pass(20_000);
    expect(bodies()).toHaveLength(0);
    await first.done();
  });

  it("signs in again after a 401 and sends the same body", async () => {
    await start();
    commandAnswers(
      { status: 401, body: { error: { code: "token_expired", message: "" } } },
      delivered(),
    );
    expect((await op("session.message", message())).ok).toBe(true);
    expect(bodies()).toHaveLength(2);
    expect(bodies()[1]).toEqual(bodies()[0]);
  });

  it("takes a tunnel's page for a lost answer", async () => {
    await start();
    commandAnswers({ status: 502, body: "Bad gateway" }, delivered());
    const call = begin("session.message", message());
    await pass(2000);
    expect((await call.done()).ok).toBe(true);
    expect(bodies()).toHaveLength(2);
  });

  it("is unknown when the other hub says so, or fails with a 500", async () => {
    await start();
    for (const answer of [
      refusedThere(502, "unknown_outcome"),
      { status: 500, body: { error: { code: "internal", message: "" } } },
    ]) {
      commandAnswers(answer);
      expect(told(await op("session.message", message()))).toEqual(UNKNOWN);
    }
  });

  it("carries the other hub's refusal as its status, code and named details only", async () => {
    await start();
    commandAnswers(
      refusedThere(409, "session_live", { holder: "plugin", path: "C:\\secret", reason: "r" }),
    );
    const result = await op("session.message", message());
    expect(result.details).toEqual({
      status: 409,
      code: "session_live",
      message: "The other computer refused the command.",
      details: { holder: "plugin", reason: "r" },
    });
    for (const [status, code] of [
      [409, "folder_trust_required"],
      [400, "bad_request"],
      [502, "launch_failed"],
    ] as const) {
      commandAnswers(refusedThere(status, code));
      expect(told(await op("session.message", message()))).toEqual(["refused", status, code]);
    }
  });

  it("sends no file and nothing to a hub that could run it twice", async () => {
    hub.meta.features = ["core-link-1"];
    await start();
    const result = await op("session.message", message());
    expect(told(result)).toEqual(["refused", 422, "unsupported"]);
    expect(result.details.details).toEqual({ reason: "machine_outdated" });
    expect(bodies()).toHaveLength(0);
    const sent = events.filter((e) => e.ev === "session.batch").flatMap((e) => e.data.items);
    expect(sent[0].upsert.steer).toMatchObject({
      message: false,
      stop: false,
      continue: false,
      reason: "machine_outdated",
    });
    const caps = events.findLast((e) => e.ev === "capabilities.changed")?.data.capabilities;
    expect(caps).toMatchObject({ message: false, continue: false, launch: true });
    expect((await op("launch.describe", { projectRoot: ROOT })).value).toEqual({
      available: false,
      reasonCode: "machine_outdated",
      options: [],
    });
  });

  it("names the files of a command by their upload ids, only to a hub that has them", async () => {
    const ids = ["upl_01ARZ3NDEKTSV4RRFFQ69G5FAV"];
    await start();
    const refused = await op("session.message", { ...message(), uploadIds: ids });
    expect(told(refused)).toEqual(["refused", 422, "unsupported"]);
    expect(bodies()).toHaveLength(0);
    await op("stop", { graceMs: 100 });

    hub.meta.features = ["core-link-1", "core-control-1", "core-bytes-1"];
    events = [];
    await start();
    commandAnswers(delivered());
    await op("session.message", { ...message(), uploadIds: ids });
    expect(bodies().at(-1)).toMatchObject({ attachments: ids });
    const caps = events.findLast((e) => e.ev === "capabilities.changed")?.data.capabilities;
    expect(caps.uploads).toBeUndefined();
  });

  it("offers the files of a hub that serves them, and none of an older one", async () => {
    await start();
    const counted = () =>
      events.filter((e) => e.ev === "session.batch").flatMap((e) => e.data.items)[0]?.upsert;
    expect(counted().artifactCount).toBeUndefined();
    expect(events.some((e) => e.ev === "capabilities.changed")).toBe(false);
    await op("stop", { graceMs: 100 });

    hub.meta.features = ["core-link-1", "core-control-1", "core-bytes-1"];
    hub.sessions = [session(UUID, { steer, artifactCount: 3 })];
    events = [];
    await start();
    expect(counted().artifactCount).toBe(3);
    const caps = events.findLast((e) => e.ev === "capabilities.changed")?.data.capabilities;
    expect(caps).toMatchObject({ artifacts: true, message: true });
  });

  it("takes every control of the other hub's sessions while it is away", async () => {
    hub.sessions = [
      session(UUID, { steer }),
      session(NEW_ID, { steer: { ...steer, continue: true }, state: "asleep", live: false }),
    ];
    await start();
    const steers = () =>
      new Map(
        events
          .filter((e) => e.ev === "session.batch")
          .flatMap((e) => e.data.items)
          .flatMap((item: Json) =>
            item.upsert ? [[item.upsert.sessionId, item.upsert.steer]] : [],
          ),
      );
    expect(steers().get(UUID)).toMatchObject({ message: true, stop: true });
    await goOffline();
    await pass(2000);
    for (const id of [UUID, NEW_ID]) {
      expect(steers().get(id)).toMatchObject({
        message: false,
        continue: false,
        reason: "machine_offline",
      });
    }
  });
});

describe("launch and continue", () => {
  const there = () => session(NEW_ID, { steer, projectId: PROJECT });
  const launch = (extra: Record<string, unknown> = {}) => ({
    projectRoot: ROOT,
    prompt: "go",
    attachments: [],
    options: {},
    commandId: COMMAND,
    ...extra,
  });

  it("hands the new session over before it answers", async () => {
    await start();
    commandAnswers(accepted({ sessionId: NEW_ID, session: there() }));
    events = [];
    let before = false;
    const call = begin("session.launch", launch({ trustFolder: true }));
    await settle(call.answered);
    before = events.some(
      (e) =>
        e.ev === "session.batch" && e.data.items.some((i: Json) => i.upsert?.sessionId === NEW_ID),
    );
    expect(before).toBe(true);
    expect((await call.done()).value).toEqual({ sessionId: NEW_ID });
    expect(bodies("/api/v1/commands/sessions.launch")).toEqual([
      { commandId: COMMAND, projectId: PROJECT, prompt: "go", options: {}, trustFolder: true },
    ]);
    // Its event has not come yet: it is not taken for a session that is gone.
    events = [];
    hub.event("health.updated", { health: hub.snapshot().health });
    await pass(2000);
    expect(events.filter((e) => e.ev === "session.batch")).toEqual([]);
  });

  it("offers the choice of an agent when that computer has several", async () => {
    await start();
    const option = (id: string) => ({
      id,
      kind: "choice",
      labelCode: "opt.mode",
      choices: [],
      default: null,
    });
    hub.answer = (url) => {
      if (url.pathname.endsWith("/launch")) {
        return {
          status: 200,
          body: {
            providers: [
              {
                provider: "claude",
                available: true,
                markersMatch: true,
                options: [option("permissions")],
              },
              {
                provider: "codex",
                available: true,
                markersMatch: false,
                options: [option("sandbox")],
                trustRequired: true,
              },
            ],
          },
        };
      }
      if (url.pathname.startsWith("/api/v1/commands/")) {
        return accepted({ sessionId: NEW_ID, session: there() });
      }
      return undefined;
    };
    const described = (await op("launch.describe", { projectRoot: ROOT })).value;
    expect(described.folderTrust).toBe("ask");
    expect(described.options.map((o: Json) => o.id)).toEqual([
      "agent",
      "claude.permissions",
      "codex.sandbox",
    ]);
    await op(
      "session.launch",
      launch({ options: { agent: "codex", "codex.sandbox": "on", "claude.permissions": "plan" } }),
    );
    await op("session.launch", launch({ options: { "claude.permissions": "plan" } }));
    expect(bodies("/api/v1/commands/sessions.launch").map((b) => [b.provider, b.options])).toEqual([
      ["codex", { sandbox: "on" }],
      ["claude", { permissions: "plan" }],
    ]);
  });

  it("continues with the permission mode where the other hub reads it", async () => {
    await start();
    commandAnswers(accepted({ sessionId: UUID, session: session(UUID, { steer }) }));
    const result = await op("session.continue", {
      sessionId: UUID,
      text: "again",
      attachments: [],
      options: { permissions: "plan" },
      takeOver: true,
      commandId: COMMAND,
    });
    expect(result.value).toEqual({ sessionId: UUID });
    expect(bodies("/api/v1/commands/sessions.continue")).toEqual([
      {
        commandId: COMMAND,
        sessionId: UUID,
        text: "again",
        permissionMode: "plan",
        takeOver: true,
      },
    ]);
  });
});

describe("command.outcome", () => {
  const outcome = (answer: unknown) => {
    hub.answer = (url) =>
      url.pathname === "/api/v1/command-outcomes" ? { status: 200, body: answer } : undefined;
    return op("command.outcome", { commandId: COMMAND });
  };

  it("answers with this hub's ids and none of the other hub's words", async () => {
    await start();
    const done = await outcome({
      state: "done",
      httpStatus: 200,
      response: {
        commandId: COMMAND,
        status: "accepted",
        result: { sessionId: "codex:abc", session: session("codex:abc", { provider: "codex" }) },
      },
    });
    expect(done.value.response.result).toEqual({
      sessionId: "pc:p.codex.abc",
      session: { sessionId: "pc:p.codex.abc" },
    });
    const failed = await outcome({
      state: "done",
      httpStatus: 409,
      response: refusedThere(409, "session_live").body,
    });
    expect(failed.value.response.error).toEqual({
      code: "session_live",
      message: "The other computer refused the command.",
    });
  });

  it("does not bring back a session, or its old state, from a stored answer", async () => {
    hub.sessions = [session(UUID, { steer, title: "new title" })];
    await start();
    const stored = (one: ReturnType<typeof session>) => ({
      state: "done",
      httpStatus: 200,
      response: {
        commandId: COMMAND,
        status: "accepted",
        result: { sessionId: one.sessionId, session: one },
      },
    });
    const upserts = () =>
      events
        .filter((e) => e.ev === "session.batch")
        .flatMap((e) => e.data.items)
        .flatMap((item: Json) => (item.upsert ? [item.upsert] : []));
    // Removed there since: only its id is told.
    events = [];
    const gone = await outcome(stored(session(NEW_ID, { steer, state: "working" })));
    expect(gone.value.response.result.sessionId).toBe(`pc:${NEW_ID}`);
    await pass(1000);
    expect(upserts()).toEqual([]);
    const at = (hub.sessions[0] as ReturnType<typeof session>).stateSince;
    const old = { stateSince: at, lastActivityAt: at, title: "old title" };
    await outcome(stored(session(UUID, { steer, ...old })));
    await pass(1000);
    expect(upserts().map((one: Json) => one.title)).toEqual(["new title"]);
  });

  it("takes a tunnel's 404 for no answer", async () => {
    await start();
    hub.answer = (url) =>
      url.pathname === "/api/v1/command-outcomes" ? { status: 404, body: "no page" } : undefined;
    expect((await op("command.outcome", { commandId: COMMAND })).ok).toBe(false);
  });

  it("relays never and running, and takes a stored unknown for unknown", async () => {
    await start();
    expect((await outcome({ state: "never" })).value).toEqual({ state: "never" });
    expect((await outcome({ state: "running" })).value).toEqual({ state: "running" });
    const stored = {
      state: "done",
      httpStatus: 502,
      response: refusedThere(502, "unknown_outcome").body,
    };
    expect((await outcome(stored)).value).toEqual({ state: "unknown" });
  });

  it("is unknown when that hub does not know this pairing's right to it", async () => {
    await start();
    hub.answer = (url) =>
      url.pathname === "/api/v1/command-outcomes"
        ? { status: 404, body: { error: { code: "not_found", message: "" } } }
        : undefined;
    expect((await op("command.outcome", { commandId: COMMAND })).value).toEqual({
      state: "unknown",
    });
    hub.revoked = true;
    hub.socket.drop(4403);
    await pass(2000);
    expect((await op("command.outcome", { commandId: COMMAND })).value).toEqual({
      state: "unknown",
    });
  });

  it("cannot be asked while the computer is away", async () => {
    await start();
    await goOffline();
    expect((await op("command.outcome", { commandId: COMMAND })).ok).toBe(false);
  });
});

describe("texts", () => {
  it("adds the labels of the other hub's agents, its own first", async () => {
    hub.extra = {
      projects: [project()],
      providers: [
        {
          id: "claude",
          name: "Claude Code",
          version: "1",
          state: "on",
          capabilities: { sessions: true },
          texts: { "opt.mode": { en: "Mode" }, machine_offline: { en: "theirs" } },
          notices: [],
        },
      ],
    };
    await start();
    const texts = events.findLast((e) => e.ev === "texts.changed")?.data.texts;
    expect(texts["opt.mode"]).toEqual({ en: "Mode" });
    expect(texts["agent.claude"]).toEqual({ en: "Claude Code" });
    expect(texts.machine_offline.en).not.toBe("theirs");
  });
});

describe("the permission mode (FB-110)", () => {
  const PATH = "/api/v1/commands/sessions.setPermissionMode";
  const ask = () =>
    op("session.setPermissionMode", { sessionId: UUID, mode: "plan", commandId: COMMAND });

  it("is passed on under the core's command id and answers the mode applied there", async () => {
    await start();
    commandAnswers(accepted({ permissionMode: "plan", session: session(UUID, { steer }) }));
    expect(await ask()).toEqual({ ok: true, value: { mode: "plan" } });
    expect(bodies(PATH)).toEqual([{ commandId: COMMAND, sessionId: UUID, mode: "plan" }]);
  });

  it("says a hub from before the command has to be updated", async () => {
    await start();
    commandAnswers(refusedThere(404, "not_found"));
    const result = await ask();
    expect(told(result)).toEqual(["refused", 422, "unsupported"]);
    expect(result.details.details).toEqual({ reason: "machine_outdated" });
  });

  it("marks the sessions of a hub that does not say whether it can switch", async () => {
    hub.sessions = [
      session(UUID, { steer }),
      session(NEW_ID, {
        steer: { ...steer, permissionMode: true, permissionModeReason: null },
        permissionMode: "plan",
      }),
    ];
    await start();
    const upsertsOf = new Map(
      events
        .filter((e) => e.ev === "session.batch")
        .flatMap((e) => e.data.items)
        .flatMap((item: Json) => (item.upsert ? [[item.upsert.sessionId, item.upsert]] : [])),
    );
    expect(upsertsOf.get(UUID)?.steer).toMatchObject({
      permissionMode: false,
      permissionModeReason: "machine_outdated",
    });
    expect(upsertsOf.get(NEW_ID)).toMatchObject({
      permissionMode: "plan",
      steer: { permissionMode: true },
    });
  });
});
