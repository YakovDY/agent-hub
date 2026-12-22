/**
 * FB-83 R5: a steer command runs at most once per `commandId`, and
 * `POST /api/v1/command-outcomes` says what became of it.
 */
import { CommandNames, CommandOutcomeResult, ErrorCodes, PairResponse } from "@agent-hub/contract";
import { ulid } from "ulid";
import { afterEach, describe, expect, it } from "vitest";
import type { ControlPort } from "../../src/api/steer-control.ts";
import { createLogger } from "../../src/log.ts";
import { runRetention } from "../../src/store/retention.ts";
import { createTestApi, pairedDevice, type TestApi, type TestApiOptions } from "../support/api.ts";
import { DeviceClient, type Http, injectHttp, newCommandId } from "../support/device-client.ts";

const HOUR = 3_600_000;

type Sent = { op: string; commandId: string | undefined };

/** A control port that notes what reaches it and answers as `reply` says. */
function fakeControl(reply: () => Promise<unknown> = async () => accepted) {
  const sent: Sent[] = [];
  const port = Object.fromEntries(
    ["launch", "continue", "setModel", "message", "interrupt", "stop"].map((op) => [
      op,
      (input: { commandId?: string }) => {
        sent.push({ op, commandId: input.commandId });
        return reply();
      },
    ]),
  ) as unknown as ControlPort;
  return { port, sent };
}

const accepted = { ok: true, delivery: "host", messageId: "msg_1" };

/** A promise the test settles; until then the command is in flight. */
function held() {
  let release: () => void = () => {};
  const promise = new Promise<unknown>((resolve) => {
    release = () => resolve(accepted);
  });
  return { promise, release };
}

let api: TestApi;
afterEach(() => api?.close());

async function setup(
  reply?: () => Promise<unknown>,
  options: Omit<TestApiOptions, "control"> = {},
) {
  const control = fakeControl(reply);
  api = await createTestApi({ ...options, control: control.port });
  const client = await pairedDevice(api);
  return { client, sent: control.sent };
}

function send(client: DeviceClient, commandId: string, text = "hi", http: Http = client.http) {
  return http({
    method: "POST",
    url: `/api/v1/commands/${CommandNames.sessionsSendMessage}`,
    token: client.token ?? "",
    body: { commandId, sessionId: "s1", text },
  });
}

function ask(client: DeviceClient, commandId: string, http: Http = client.http) {
  return http({
    method: "POST",
    url: "/api/v1/command-outcomes",
    token: client.token ?? "",
    body: { commandId },
  });
}

async function outcome(client: DeviceClient, commandId: string, http?: Http) {
  const answer = await ask(client, commandId, http);
  expect(answer.status).toBe(200);
  return CommandOutcomeResult.parse(answer.body);
}

const codeOf = (body: unknown) => (body as { error: { code: string } }).error.code;

async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function restarted(): Promise<Http> {
  return injectHttp(await api.restart(), api.host);
}

async function coreDevice(name = "Other hub"): Promise<DeviceClient> {
  const client = await DeviceClient.create(api.http);
  const response = await api.http({
    method: "POST",
    url: "/api/v1/pair",
    body: {
      code: api.auth.createPairingCode(api.port()).code,
      name,
      publicKey: client.publicKey,
      role: "core",
    },
  });
  client.deviceId = PairResponse.parse(response.body).device.deviceId;
  await client.signIn();
  return client;
}

describe("exactly once", () => {
  it("never sends again after the core died between the delivery and the store", async () => {
    const gate = held();
    const { client, sent } = await setup(() => gate.promise);
    const id = newCommandId();
    const first = send(client, id);
    await until(() => sent.length === 1);
    expect(await outcome(client, id)).toEqual({ state: "running" });

    const after = await restarted();
    const repeat = await send(client, id, "hi", after);
    expect([repeat.status, codeOf(repeat.body)]).toEqual([502, ErrorCodes.unknownOutcome]);
    expect(await outcome(client, id, after)).toEqual({ state: "unknown" });
    const other = await send(client, id, "something else", after);
    expect(codeOf(other.body)).toBe(ErrorCodes.commandIdReused);
    expect(sent).toEqual([{ op: "message", commandId: id }]);
    gate.release();
    await first;
  });

  it("does not run again when the result could not be stored", async () => {
    const { client, sent } = await setup();
    api.db.exec(
      "CREATE TRIGGER no_store BEFORE INSERT ON commands BEGIN SELECT RAISE(ABORT, 'full'); END",
    );
    const id = newCommandId();
    expect((await send(client, id)).status).toBe(200);
    const repeat = await send(client, id);
    expect(codeOf(repeat.body)).toBe(ErrorCodes.unknownOutcome);
    expect(await outcome(client, id)).toEqual({ state: "unknown" });
    expect(sent).toHaveLength(1);
  });

  it("does not run again after a 500", async () => {
    const { client, sent } = await setup(async () => {
      throw new Error("broke after the host took the text");
    });
    const id = newCommandId();
    expect((await send(client, id)).status).toBe(500);
    const repeat = await send(client, id);
    expect([repeat.status, codeOf(repeat.body)]).toEqual([502, ErrorCodes.unknownOutcome]);
    expect(sent).toHaveLength(1);
  });

  it("keeps the record when a clock that was days behind is set right", async () => {
    const { client, sent } = await setup(undefined, { fakeClock: true });
    const real = Date.now();
    const id = `cmd_${ulid(real)}`;
    const closed = `cmd_${ulid(real)}`;
    api.clock.now = real - 48 * HOUR;
    await client.signIn();
    expect((await send(client, id)).status).toBe(200);
    expect(await outcome(client, closed)).toEqual({ state: "never" });

    api.clock.now = real + 1000;
    await client.signIn();
    await runRetention({
      db: api.db,
      backupDir: api.dir,
      logsDir: api.dir,
      historyDays: 90,
      now: () => api.clock.now,
      log: createLogger({ dir: null }),
    });
    expect(await outcome(client, id)).toEqual({ state: "unknown" });
    expect(codeOf((await send(client, id)).body)).toBe(ErrorCodes.unknownOutcome);
    expect(codeOf((await send(client, closed)).body)).toBe(ErrorCodes.commandClosed);
    expect(sent).toHaveLength(1);
  });

  it("has the start on the disk before it runs, so a power loss cannot undo it", async () => {
    const levels: unknown[] = [];
    const level = () => api.db.prepare("PRAGMA synchronous").get();
    const { client, sent } = await setup();
    api.db.function("note_level", () => {
      levels.push(level());
      return null;
    });
    api.db.exec(
      "CREATE TEMP TRIGGER on_start AFTER INSERT ON command_starts BEGIN SELECT note_level(); END",
    );
    await send(client, newCommandId());
    // 2 is FULL; the rest of the store goes back to NORMAL.
    expect(levels).toEqual([{ synchronous: 2 }]);
    expect(level()).toEqual({ synchronous: 1 });
    expect(sent).toHaveLength(1);
  });

  it("does not run at all when the start cannot be recorded", async () => {
    const { client, sent } = await setup();
    api.db.exec(
      "CREATE TRIGGER no_start BEFORE INSERT ON command_starts BEGIN SELECT RAISE(ABORT, 'full'); END",
    );
    expect((await send(client, newCommandId())).status).toBe(500);
    expect(sent).toEqual([]);
  });

  it("records a start for each of the six steer commands, and hands the id on", async () => {
    const { client, sent } = await setup(async () => ({
      ok: false,
      status: 409,
      code: ErrorCodes.channelBusy,
      message: "busy",
    }));
    api.db.exec(
      `INSERT INTO projects (id, name, root_path, color, palette_index, created_at, updated_at)
       VALUES ('prj_1', 'shop', '/work/shop', '#FF8800', 1, 1, 1)`,
    );
    api.apply({
      kind: "poll",
      rows: [
        {
          sessionId: "s1",
          cwd: "/work/shop",
          kind: "interactive",
          startedAt: Date.now(),
          pid: process.pid,
          status: "idle",
        },
      ],
      startedAt: { wall: Date.now(), mono: performance.now() },
      endedAt: { wall: Date.now(), mono: performance.now() },
    });
    const bodies: Array<[string, Record<string, unknown>]> = [
      [CommandNames.sessionsLaunch, { projectId: "prj_1", prompt: "go" }],
      [CommandNames.sessionsContinue, { sessionId: "s1", text: "go" }],
      [CommandNames.sessionsSendMessage, { sessionId: "s1", text: "go" }],
      [CommandNames.sessionsInterrupt, { sessionId: "s1" }],
      [CommandNames.sessionsStop, { sessionId: "s1" }],
      [CommandNames.sessionsSetModel, { sessionId: "s1", model: "opus" }],
    ];
    const ids: Array<{ name: string; command_id: string }> = [];
    for (const [name, body] of bodies) {
      const commandId = newCommandId();
      ids.push({ name, command_id: commandId });
      await client.command(name, { commandId, ...body });
    }
    expect(
      api.db.prepare("SELECT name, command_id FROM command_starts ORDER BY rowid").all(),
    ).toEqual(ids);
    expect(sent.map((call) => call.commandId)).toEqual(ids.map((row) => row.command_id));
  });
});

describe("command-outcomes", () => {
  it("answers done with the command's own status and response", async () => {
    const { client } = await setup();
    const id = newCommandId();
    const answer = await send(client, id);
    expect(await outcome(client, id)).toEqual({
      state: "done",
      httpStatus: 200,
      response: answer.body,
    });
  });

  it("closes an id it answers never: the original, arriving late, is refused", async () => {
    const { client, sent } = await setup();
    const id = newCommandId();
    expect(await outcome(client, id)).toEqual({ state: "never" });
    const late = await send(client, id);
    expect([late.status, codeOf(late.body)]).toEqual([409, ErrorCodes.commandClosed]);
    expect(sent).toEqual([]);
    expect(await outcome(client, id)).toEqual({ state: "never" });
    // A synchronous command honours it too.
    const seen = await client.command(CommandNames.sessionsMarkSeen, {
      commandId: id,
      sessionId: "s1",
      turnEndAt: "2026-12-22T10:00:00.000Z",
    });
    expect([seen.status, codeOf(seen.body)]).toEqual([409, ErrorCodes.commandClosed]);
  });

  it("never says never about an id older than 12 h, or one without a time", async () => {
    const { client, sent } = await setup();
    const old = `cmd_${ulid(Date.now() - 13 * HOUR)}`;
    expect(await outcome(client, old)).toEqual({ state: "unknown" });
    expect(await outcome(client, `cmd_${"Z".repeat(26)}`)).toEqual({ state: "unknown" });
    expect((await send(client, old)).status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(await outcome(client, `cmd_${ulid(Date.now() - 11 * HOUR)}`)).toEqual({
      state: "never",
    });
  });

  it("tells a core device of its own commands only", async () => {
    const gate = held();
    const replies = [async () => accepted as unknown, () => gate.promise];
    const { client: person, sent } = await setup(() =>
      (replies.shift() as () => Promise<unknown>)(),
    );
    const core = await coreDevice();
    const second = await coreDevice("Third hub");

    const done = newCommandId();
    await send(core, done);
    const running = newCommandId();
    const pending = send(core, running);
    await until(() => sent.length === 2);
    const closed = newCommandId();
    expect(await outcome(core, closed)).toEqual({ state: "never" });

    for (const id of [done, running, closed]) {
      const answer = await ask(second, id);
      expect([answer.status, codeOf(answer.body)]).toEqual([404, ErrorCodes.notFound]);
    }
    expect((await outcome(core, done)).state).toBe("done");
    expect((await outcome(core, running)).state).toBe("running");
    // A person's device may ask about any.
    expect((await outcome(person, done)).state).toBe("done");
    gate.release();
    await pending;
  });
});

describe("a command of another computer", () => {
  const unknown = {
    ok: false,
    status: 502,
    code: ErrorCodes.unknownOutcome,
    message: "no answer",
  };

  async function machine(reply: () => Promise<unknown>) {
    const asked: Array<[string, string]> = [];
    const there: { answer: () => Promise<CommandOutcomeResult> } = {
      answer: async () => ({ state: "done", httpStatus: 200, response: { from: "there" } }),
    };
    const set = await setup(reply, {
      machineCommands: {
        of: (target) => (target.sessionId === "s1" ? "pc" : null),
        outcome: (id, commandId) => {
          asked.push([id, commandId]);
          return there.answer();
        },
      },
    });
    return { ...set, asked, there };
  }

  it("is asked there when the stored answer does not know, and nothing is kept", async () => {
    const { client, asked, there } = await machine(async () => unknown);
    const id = newCommandId();
    expect((await send(client, id)).status).toBe(502);
    const expected = { state: "done", httpStatus: 200, response: { from: "there" } };
    expect(await outcome(client, id)).toEqual(expected);
    there.answer = async () => ({ state: "never" });
    expect(await outcome(client, id)).toEqual({ state: "never" });
    expect(asked).toEqual([
      ["pc", id],
      ["pc", id],
    ]);
    there.answer = async () => {
      throw new Error("offline");
    };
    const offline = await ask(client, id);
    expect([offline.status, codeOf(offline.body)]).toEqual([502, ErrorCodes.machineUnreachable]);
  });

  it("gets this hub's own form of the session the other computer names", async () => {
    const { client, there } = await machine(async () => unknown);
    api.db.exec(
      `INSERT INTO projects (id, name, root_path, color, palette_index, created_at, updated_at)
       VALUES ('prj_1', 'shop', '/work/shop', '#FF8800', 1, 1, 1)`,
    );
    api.apply({
      kind: "poll",
      rows: [
        {
          sessionId: "s1",
          cwd: "/work/shop",
          kind: "interactive",
          startedAt: Date.now(),
          pid: process.pid,
          status: "idle",
        },
      ],
      startedAt: { wall: Date.now(), mono: performance.now() },
      endedAt: { wall: Date.now(), mono: performance.now() },
    });
    const named = (sessionId: string): CommandOutcomeResult => ({
      state: "done",
      httpStatus: 200,
      response: { status: "accepted", result: { model: null, session: { sessionId } } },
    });
    const id = newCommandId();
    await send(client, id);
    there.answer = async () => named("s1");
    const known = await outcome(client, id);
    expect(known.state === "done" && known.response.result).toMatchObject({
      session: { sessionId: "s1", cwd: "/work/shop" },
    });
    // One the roster lacks is left out rather than relayed half.
    there.answer = async () => named("nobody");
    const unknownOne = await outcome(client, id);
    expect(unknownOne.state === "done" && unknownOne.response.result).toEqual({ model: null });
  });

  it("is unknown for a stored unknown answer with nobody left to ask", async () => {
    const { client, asked } = await machine(async () => unknown);
    const id = newCommandId();
    await send(client, id);
    api.db.exec("DELETE FROM command_starts");
    expect(await outcome(client, id)).toEqual({ state: "unknown" });
    expect(asked).toEqual([]);
  });

  it("is asked there when only the start row is left, and not while it runs", async () => {
    const gate = held();
    const { client, sent, asked } = await machine(() => gate.promise);
    const id = newCommandId();
    const first = send(client, id);
    await until(() => sent.length === 1);
    expect(await outcome(client, id)).toEqual({ state: "running" });
    expect(asked).toEqual([]);
    expect((await outcome(client, id, await restarted())).state).toBe("done");
    expect(asked).toEqual([["pc", id]]);
    gate.release();
    await first;
  });

  it("is answered from the store when the answer is definitive", async () => {
    const { client, asked } = await machine(async () => accepted);
    const id = newCommandId();
    await send(client, id);
    expect((await outcome(client, id)).state).toBe("done");
    expect(asked).toEqual([]);
  });
});
