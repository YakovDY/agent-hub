/** `createHub` against a scripted core: what goes out, and what the hub makes of the answers. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, NetworkError } from "../src/client.ts";
import { memoryStore } from "../src/device-store.ts";
import { createHub, type Hub } from "../src/hub.ts";
import { isUnsettled } from "../src/outcomes.ts";
import { commandIdOf } from "../src/routes.ts";
import { CLIENT_VERSION } from "../src/version.ts";
import { FakeSocket, tick } from "./support/fake-socket.ts";
import { EPOCH, session, snapshot, T } from "./support/fixtures.ts";

const DEVICE = {
  deviceId: "dev_01J9Z3K5V7X8Y9Z0A1B2C3D4E5",
  name: "test",
  createdAt: T,
  lastSeenAt: null,
  current: true,
};

interface Call {
  url: string;
  method: string;
  body: Record<string, unknown> | undefined;
  auth: string | undefined;
}

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status });
}

let hub: Hub | null = null;
afterEach(() => {
  hub?.stop();
  hub = null;
});

function setup(options: { minClientVersion?: string } = {}) {
  FakeSocket.instances = [];
  const calls: Call[] = [];
  const answers = new Map<string, () => Response>();
  answers.set("/api/meta", () =>
    json(200, {
      apiVersion: 1,
      minClientVersion: options.minClientVersion ?? "0.1.0",
      coreVersion: "0.1.0",
      epoch: EPOCH,
    }),
  );
  answers.set("/api/v1/pair", () => json(200, { device: DEVICE }));
  answers.set("/api/v1/auth/challenge", () => json(200, { nonce: "n", expiresAt: T }));
  answers.set("/api/v1/auth/token", () =>
    json(200, {
      token: "tok",
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      device: DEVICE,
    }),
  );
  answers.set("/api/v1/snapshot", () => json(200, snapshot([session("s1")])));
  const fetchFake = (async (url: string, init: RequestInit) => {
    const path = url.replace("http://core.test", "");
    const headers = init.headers as Record<string, string>;
    calls.push({
      url: path,
      method: init.method ?? "GET",
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
      auth: headers.authorization,
    });
    const answer = answers.get(path.split("?")[0] ?? "");
    if (!answer) throw new TypeError("fetch failed");
    return answer();
  }) as typeof fetch;
  hub = createHub({
    baseUrl: "http://core.test/",
    store: memoryStore(),
    fetch: fetchFake,
    WebSocket: FakeSocket as unknown as typeof WebSocket,
  });
  return { hub, calls, answers };
}

async function paired(options?: { minClientVersion?: string }) {
  const t = setup(options);
  t.hub.start();
  await tick();
  await t.hub.auth.pair("K7QM-2XRT", "test");
  await tick();
  return t;
}

describe("createHub", () => {
  it("pairs, loads the roster and follows the socket", async () => {
    const t = setup();
    t.hub.start();
    await tick();
    expect(t.hub.auth.state).toEqual({ status: "unpaired" });
    expect(t.hub.roster.state.connection).toBe("idle");
    await t.hub.auth.pair("K7QM-2XRT", "test");
    await tick();
    expect(t.hub.auth.state.status).toBe("ready");
    expect(t.hub.roster.state.sessions).toHaveLength(1);
    expect(t.hub.roster.state).toBe(t.hub.roster.state);
    const ws = FakeSocket.last();
    expect(ws.url).toBe("ws://core.test/api/v1/events");
    ws.open();
    ws.receive({ op: "ready", epoch: EPOCH, seq: 1, replayed: 0 });
    expect(t.hub.roster.state.connection).toBe("live");
    const seen: string[] = [];
    t.hub.onEvent((event) => seen.push(event.type));
    ws.receive({ epoch: EPOCH, seq: 2, type: "brand.new", at: T, data: {} });
    expect(seen).toEqual(["brand.new"]);
    t.hub.stop();
    expect(ws.closed).toBe(1000);
    expect(t.hub.roster.state.connection).toBe("idle");
  });

  it("builds a request from its route, signed in only where the route asks", async () => {
    const t = await paired();
    t.answers.set("/api/v1/projects/a%2Fb/history", () =>
      json(200, { items: [], nextCursor: null }),
    );
    const history = await t.hub.request("GET /api/v1/projects/:projectId/history", {
      params: { projectId: "a/b" },
      query: { limit: "5", cursor: undefined },
    });
    expect(history.items).toEqual([]);
    expect(t.calls.at(-1)).toMatchObject({
      url: "/api/v1/projects/a%2Fb/history?limit=5",
      method: "GET",
      auth: "Bearer tok",
    });
    await t.hub.request("GET /api/meta");
    expect(t.calls.at(-1)?.auth).toBeUndefined();
  });

  it("repeats a lost command under one id, then hands the id to the caller", async () => {
    const t = await paired();
    const error = await t.hub
      .command("sessions.sendMessage", { sessionId: "s1", text: "go" })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NetworkError);
    expect(isUnsettled(error)).toBe(true);
    const sends = t.calls.filter((c) => c.url === "/api/v1/commands/sessions.sendMessage");
    expect(sends).toHaveLength(3);
    const ids = new Set(sends.map((c) => c.body?.commandId));
    expect([...ids]).toEqual([commandIdOf(error)]);

    t.answers.set("/api/v1/command-outcomes", () => json(200, { state: "never" }));
    expect(await t.hub.outcome(commandIdOf(error) ?? "")).toEqual({ state: "never" });
  });

  it("returns the whole envelope, and a refusal as an ApiError with its id", async () => {
    const t = await paired();
    const commandId = "cmd_01J9Z3K5V7X8Y9Z0A1B2C3D4E5";
    t.answers.set("/api/v1/commands/sessions.interrupt", () =>
      json(200, { commandId, status: "accepted", result: { messageId: "m1", delivery: "host" } }),
    );
    const done = await t.hub.command("sessions.interrupt", { sessionId: "s1" }, { commandId });
    expect(done.commandId).toBe(commandId);
    t.answers.set("/api/v1/commands/sessions.interrupt", () =>
      json(409, { error: { code: "something_new", message: "" } }),
    );
    const error = await t.hub
      .command("sessions.interrupt", { sessionId: "s1" })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ code: "something_new" });
    expect(commandIdOf(error)).toMatch(/^cmd_/);
    expect(isUnsettled(error)).toBe(false);
  });

  it("reads a conversation, subscribes and drops repeated items", async () => {
    const t = await paired();
    const item = (itemId: string) => ({
      itemId,
      at: T,
      kind: "user_text",
      agentId: null,
      parentToolUseId: null,
      cut: false,
      text: itemId,
    });
    t.answers.set("/api/v1/sessions/s1/conversation", () =>
      json(200, {
        sessionId: "s1",
        agentId: null,
        items: [item("i1")],
        headItemId: "i1",
        olderCursor: null,
        live: true,
        truncated: false,
      }),
    );
    const ws = FakeSocket.last();
    ws.open();
    ws.receive({ op: "ready", epoch: EPOCH, seq: 1, replayed: 0 });
    const conversation = t.hub.conversation("s1");
    conversation.start();
    await tick();
    expect(ws.sent.at(-1)).toEqual({ op: "subscribe", sessionId: "s1", after: "i1" });
    ws.receive({
      op: "conversation",
      sessionId: "s1",
      items: [item("i1"), item("i2")],
      headItemId: "i2",
      reset: false,
    });
    expect(conversation.state.items.map((i) => i.itemId)).toEqual(["i1", "i2"]);
    conversation.stop();
    expect(ws.sent.at(-1)).toEqual({ op: "unsubscribe", sessionId: "s1" });
  });

  it("says what became of an attempt: done, refused, unknown or still open", async () => {
    const t = await paired();
    const path = "/api/v1/commands/sessions.interrupt";
    const outcomes = "/api/v1/command-outcomes";
    const commandId = "cmd_01J9Z3K5V7X8Y9Z0A1B2C3D4E5";
    const result = { messageId: "m1", delivery: "host" };
    const press = () => t.hub.attempt("sessions.interrupt", { sessionId: "s1" }, { commandId });
    const refused = (code: string) => ({
      commandId,
      status: "rejected",
      error: { code, message: "" },
    });

    t.answers.set(path, () => json(200, { commandId, status: "accepted", result }));
    expect(await press()).toEqual({ state: "done", result });
    t.answers.set(path, () => json(409, refused("session_not_live")));
    expect(await press()).toMatchObject({ state: "failed", error: { code: "session_not_live" } });
    expect(t.calls.some((c) => c.url === outcomes)).toBe(false);

    // From here every answer is lost, and the hub is asked.
    t.answers.delete(path);
    const asked = async (status: number, body: unknown) => {
      t.answers.set(outcomes, () => json(status, body));
      const first = await press();
      expect(await t.hub.settle("sessions.interrupt", commandId)).toEqual(first);
      return first;
    };
    const response = { commandId, status: "accepted", result };
    expect(await asked(200, { state: "done", httpStatus: 200, response })).toEqual({
      state: "done",
      result,
    });
    // An answer that lacks something still says that it ran.
    expect(await asked(200, { state: "done", httpStatus: 200, response: {} })).toEqual({
      state: "done",
      result: null,
    });
    expect(
      await asked(200, { state: "done", httpStatus: 409, response: refused("channel_busy") }),
    ).toMatchObject({ state: "failed", error: { code: "channel_busy", commandId } });
    expect(
      await asked(200, { state: "done", httpStatus: 500, response: refused("internal") }),
    ).toEqual({ state: "unknown" });
    expect(await asked(200, { state: "never" })).toMatchObject({
      state: "failed",
      error: { code: "command_closed" },
    });
    expect(await asked(200, { state: "unknown" })).toEqual({ state: "unknown" });
    expect(await asked(404, { error: { code: "not_found", message: "" } })).toEqual({
      state: "unknown",
    });
    const open = { state: "open", commandId };
    expect(await asked(200, { state: "running" })).toEqual(open);
    expect(await asked(502, { error: { code: "machine_unreachable", message: "" } })).toEqual(open);
    t.answers.delete(outcomes);
    expect(await press()).toEqual(open);
    // A mistake of the caller is thrown, not reported as an end.
    await expect(
      t.hub.attempt("sessions.nothing" as never, {} as never, { commandId }),
    ).rejects.toThrow(/no such command/);
  });

  it("tells in one word what to show, and an empty list from an unread one", async () => {
    const t = setup();
    const views: string[] = [];
    t.hub.subscribe(() => {
      if (views.at(-1) !== t.hub.view) views.push(t.hub.view);
    });
    expect(t.hub.view).toBe("loading");
    t.answers.set("/api/v1/snapshot", () => json(200, snapshot([])));
    t.hub.start();
    await tick();
    expect(t.hub.view).toBe("pair");
    expect(t.hub.roster.state.loaded).toBe(false);
    await t.hub.auth.pair("K7QM-2XRT", "test");
    await tick();
    expect(t.hub.view).toBe("data");
    expect(t.hub.roster.state).toMatchObject({ loaded: true, sessions: [] });
    // The connection is gone, the data stays.
    FakeSocket.last().open();
    FakeSocket.last().serverClose(1006);
    expect(t.hub.view).toBe("data");
    expect(views).toEqual(["pair", "loading", "data"]);
    t.hub.stop();
    expect(t.hub.roster.state.loaded).toBe(false);
  });

  it("is offline or failed only while there is no data", async () => {
    const t = setup();
    t.hub.start();
    await tick();
    t.answers.delete("/api/v1/auth/challenge");
    await t.hub.auth.pair("K7QM-2XRT", "test").catch(() => {});
    expect(t.hub.view).toBe("offline");
    t.answers.set("/api/v1/auth/challenge", () =>
      json(429, { error: { code: "rate_limited", message: "" } }),
    );
    await t.hub.auth.retry();
    expect(t.hub.view).toBe("failed");
  });

  it("knows that a refused repeat of a lost command settles nothing", async () => {
    const t = await paired();
    const path = "/api/v1/commands/sessions.sendMessage";
    const send = () =>
      t.hub.command("sessions.sendMessage", { sessionId: "s1", text: "go" }).catch((e) => e);
    /** The first attempt loses its answer; the repeats get what `next` says. */
    const lostThen = (next: () => Response) => {
      let first = true;
      t.answers.set(path, () => {
        if (!first) return next();
        first = false;
        throw new TypeError("connection reset");
      });
    };
    const refusal = (status: number, code: string) => () =>
      json(status, { error: { code, message: "" } });

    lostThen(refusal(429, "rate_limited"));
    let error = await send();
    expect(isUnsettled(error)).toBe(true);
    expect(commandIdOf(error)).toBe(t.calls.at(-1)?.body?.commandId);

    // The core restarted, and the sign-in after it is refused.
    lostThen(refusal(401, "unauthenticated"));
    t.answers.set("/api/v1/auth/challenge", refusal(429, "rate_limited"));
    error = await send();
    expect(isUnsettled(error)).toBe(true);
    expect(commandIdOf(error)).toMatch(/^cmd_/);

    // Nothing was lost before it: the refusal settles the command.
    t.answers.set("/api/v1/auth/challenge", () => json(200, { nonce: "n", expiresAt: T }));
    t.answers.set(path, refusal(429, "rate_limited"));
    expect(isUnsettled(await send())).toBe(false);

    // So does the core's answer to the command itself.
    lostThen(() =>
      json(409, {
        commandId: "cmd_x",
        status: "rejected",
        error: { code: "session_not_live", message: "" },
      }),
    );
    expect(isUnsettled(await send())).toBe(false);
  });

  it("gives each command that waited for one failed sign-in its own id", async () => {
    const t = await paired();
    t.answers.set("/api/v1/commands/sessions.interrupt", () =>
      json(401, { error: { code: "unauthenticated", message: "" } }),
    );
    t.answers.delete("/api/v1/auth/challenge");
    const ids = ["cmd_01J9Z3K5V7X8Y9Z0A1B2C3D4E5", "cmd_01J9Z3K5V7X8Y9Z0A1B2C3D4E6"];
    const errors = await Promise.all(
      ids.map((commandId) =>
        t.hub.command("sessions.interrupt", { sessionId: "s1" }, { commandId }).catch((e) => e),
      ),
    );
    expect(errors.every((e) => e instanceof NetworkError)).toBe(true);
    expect(errors.map(commandIdOf)).toEqual(ids);
  });

  it("keeps the live data when a listener of the interface throws", async () => {
    const report = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("reportError", undefined);
    const t = setup();
    t.hub.roster.subscribe(() => {
      throw new Error("render failed");
    });
    t.hub.start();
    await tick();
    await t.hub.auth.pair("K7QM-2XRT", "test");
    await tick();
    const ws = FakeSocket.last();
    ws.open();
    ws.receive({ op: "ready", epoch: EPOCH, seq: 1, replayed: 0 });
    expect(t.hub.roster.state.connection).toBe("live");
    expect(report).toHaveBeenCalled();
    report.mockRestore();
    vi.unstubAllGlobals();
  });

  it("shares one subscription between two views of a session", async () => {
    const t = await paired();
    const item = (itemId: string) => ({
      itemId,
      at: T,
      kind: "user_text",
      agentId: null,
      parentToolUseId: null,
      cut: false,
      text: itemId,
    });
    const pageOf = (...ids: string[]) =>
      json(200, {
        sessionId: "s1",
        agentId: null,
        items: ids.map(item),
        headItemId: ids.at(-1),
        olderCursor: null,
        live: true,
        truncated: false,
      });
    const path = "/api/v1/sessions/s1/conversation";
    const ws = FakeSocket.last();
    ws.open();
    ws.receive({ op: "ready", epoch: EPOCH, seq: 1, replayed: 0 });
    t.answers.set(path, () => pageOf("i1"));
    const first = t.hub.conversation("s1");
    first.start();
    await tick();
    // The second reads a newer page; the first has not been sent i2 yet.
    t.answers.set(path, () => pageOf("i1", "i2"));
    const second = t.hub.conversation("s1");
    second.start();
    await tick();
    expect(ws.sent.at(-1)).toEqual({ op: "subscribe", sessionId: "s1", after: "i1" });
    first.stop();
    expect(ws.sent.at(-1)).toEqual({ op: "subscribe", sessionId: "s1", after: "i1" });
    second.stop();
    expect(ws.sent.at(-1)).toEqual({ op: "unsubscribe", sessionId: "s1" });
  });

  it("refuses an address it could not use", () => {
    for (const baseUrl of ["127.0.0.1:47800", "localhost:47800", "/hub"]) {
      expect(() => createHub({ baseUrl })).toThrow(TypeError);
    }
  });

  it("says when the core asks for a newer library", async () => {
    expect((await paired()).hub.compatibility).toBe("ok");
    expect((await paired({ minClientVersion: "9.0.0" })).hub.compatibility).toBe("client_too_old");
  });

  it("wants an address outside a page", () => {
    vi.stubGlobal("location", undefined);
    expect(() => createHub()).toThrow(TypeError);
    vi.unstubAllGlobals();
  });
});

describe("library version", () => {
  const read = (path: string) =>
    JSON.parse(readFileSync(join(import.meta.dirname, path), "utf8")) as {
      version: string;
      agentHub?: { minClientVersion?: string };
    };

  it("is the package's, and not below what the core of this repo asks for", () => {
    expect(CLIENT_VERSION).toBe(read("../package.json").version);
    const core = read("../../core/package.json");
    const asked = core.agentHub?.minClientVersion ?? core.version;
    expect(CLIENT_VERSION.localeCompare(asked, "en", { numeric: true })).toBeGreaterThanOrEqual(0);
  });
});
