/**
 * `POST /api/v1/commands/sessions.remove` (story 1.9, criteria 1–3): contract-parsed answers,
 * every error code, the stored flag, `session.removed {user}` only for roster sessions, and
 * row R1 bringing a removed session back with `session.added`.
 */
import {
  CommandRejected,
  ErrorEnvelope,
  type EventEnvelope,
  ProjectsRegisterAccepted,
  SessionAddedData,
  SessionRemovedData,
  SessionsRemoveAccepted,
  Snapshot,
} from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentRow } from "../../src/providers/claude/agents-poller/row.ts";
import { loadSessions } from "../../src/store/sessions.ts";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";
import { type DeviceClient, type HttpResult, newCommandId } from "../support/device-client.ts";
import { createSandbox, type Sandbox } from "../support/sandbox.ts";
import { seedSession } from "../support/sessions.ts";

const HOUR = 3_600_000;

function expectRejected(result: HttpResult, status: number, code: string): void {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  expect(CommandRejected.parse(result.body).error.code).toBe(code);
}

describe("sessions.remove", () => {
  let api: TestApi;
  let sandbox: Sandbox;
  let client: DeviceClient;
  let root: string;
  let projectId: string;
  let events: EventEnvelope[];

  beforeEach(async () => {
    sandbox = createSandbox("api-sessions-remove");
    api = await createTestApi({ homeDir: sandbox.dir("home"), fakeClock: true });
    client = await pairedDevice(api);
    root = sandbox.dir("home/shop");
    const registered = await client.command("projects.register", {
      commandId: newCommandId(),
      path: root,
    });
    projectId = ProjectsRegisterAccepted.parse(registered.body).result.project.projectId;
    events = [];
    api.bus.subscribe((event) => events.push(event));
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

  function remove(sessionId: string, commandId = newCommandId()): Promise<HttpResult> {
    return client.command("sessions.remove", { commandId, sessionId });
  }

  async function snapshotIds(): Promise<string[]> {
    const response = await client.http({
      method: "GET",
      url: "/api/v1/snapshot",
      token: client.token ?? "",
    });
    return Snapshot.parse(response.body).sessions.map((s) => s.sessionId);
  }

  function storedRemovedAt(sessionId: string): number | null | undefined {
    const row = api.db
      .prepare("SELECT removed_at FROM sessions WHERE session_id = ?")
      .get(sessionId) as { removed_at: number | null } | undefined;
    return row?.removed_at;
  }

  it("removes a live idle session: stored flag, session.removed {user}, gone from the snapshot", async () => {
    poll([{ sessionId: "s-idle" }]);
    events.length = 0;
    const commandId = newCommandId();
    const response = await remove("s-idle", commandId);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(SessionsRemoveAccepted.parse(response.body)).toEqual({
      commandId,
      status: "accepted",
      result: {},
    });
    expect(storedRemovedAt("s-idle")).toBe(api.clock.now);
    expect(events.map((e) => [e.type, SessionRemovedData.parse(e.data)])).toEqual([
      ["session.removed", { sessionId: "s-idle", projectId, reason: "user" }],
    ]);
    expect(await snapshotIds()).toEqual([]);
    // The process is untouched: the session is still live in memory.
    expect(api.roster.entry("s-idle")?.record).toMatchObject({ live: true, pid: 100 });
    expect(api.logLines.some((l) => l.includes('"session_removed"'))).toBe(true);

    // The same commandId and body answers the stored result; nothing happens again.
    events.length = 0;
    const repeat = await remove("s-idle", commandId);
    expect(repeat.body).toEqual(response.body);
    expect(events).toEqual([]);
    // The same commandId with another body is refused.
    expectRejected(await remove("s-other", commandId), 409, "command_id_reused");
  });

  it("removes asleep and ended sessions loaded from the store", async () => {
    const now = api.clock.now;
    seedSession(api.db, {
      sessionId: "s-asleep",
      projectId,
      cwd: root,
      lastActivityAt: now - HOUR,
    });
    seedSession(api.db, { sessionId: "s-ended", projectId, cwd: root, lastActivityAt: now - HOUR });
    api.db.prepare("UPDATE sessions SET state = 'ended' WHERE session_id = 's-ended'").run();
    api.roster.load(loadSessions(api.db), now);
    expect((await snapshotIds()).sort()).toEqual(["s-asleep", "s-ended"]);
    for (const id of ["s-asleep", "s-ended"]) {
      expect((await remove(id)).status).toBe(200);
    }
    expect(events.map((e) => [e.type, (e.data as { sessionId: string }).sessionId])).toEqual([
      ["session.removed", "s-asleep"],
      ["session.removed", "s-ended"],
    ]);
    expect(await snapshotIds()).toEqual([]);
  });

  it("refuses working and waiting sessions (409 session_active) and unknown ids (404)", async () => {
    poll([
      { sessionId: "s-busy", status: "busy", pid: 101 },
      { sessionId: "s-wait", status: "waiting", pid: 102, waitingFor: "permission prompt" },
    ]);
    events.length = 0;
    expectRejected(await remove("s-busy"), 409, "session_active");
    expectRejected(await remove("s-wait"), 409, "session_active");
    expectRejected(await remove("s-unknown"), 404, "session_not_found");
    expect(events).toEqual([]);
    expect(storedRemovedAt("s-busy")).toBeNull();
    expect(storedRemovedAt("s-wait")).toBeNull();
    expect((await snapshotIds()).sort()).toEqual(["s-busy", "s-wait"]);
  });

  it("an aged-out session still sends session.removed; an already removed one is silent", async () => {
    const now = api.clock.now;
    seedSession(api.db, {
      sessionId: "s-aged",
      projectId,
      cwd: root,
      lastActivityAt: now - 49 * HOUR,
    });
    api.roster.load(loadSessions(api.db), now);
    // It may have crossed the window after the last sweep, so clients can still show it.
    expect((await remove("s-aged")).status).toBe(200);
    expect(storedRemovedAt("s-aged")).toBe(now);
    expect(events.map((e) => [e.type, SessionRemovedData.parse(e.data)])).toEqual([
      ["session.removed", { sessionId: "s-aged", projectId, reason: "user" }],
    ]);
    events.length = 0;
    expect((await remove("s-aged")).status).toBe(200);
    expect(storedRemovedAt("s-aged")).toBe(now);
    expect(events).toEqual([]);
  });

  it("R1: a removed session that starts work returns through session.added", async () => {
    poll([{ sessionId: "s-idle" }]);
    await remove("s-idle");
    poll([{ sessionId: "s-idle" }]);
    expect(await snapshotIds()).toEqual([]);
    events.length = 0;
    poll([{ sessionId: "s-idle", status: "busy" }]);
    expect(events.map((e) => e.type)).toEqual(["session.added"]);
    expect(SessionAddedData.parse(events[0]?.data).session).toMatchObject({
      sessionId: "s-idle",
      state: "working",
    });
    expect(storedRemovedAt("s-idle")).toBeNull();
    expect(await snapshotIds()).toEqual(["s-idle"]);
  });

  it("validates the body and requires a token", async () => {
    const bad = await client.command("sessions.remove", { commandId: newCommandId() });
    expect(bad.status).toBe(400);
    expect(ErrorEnvelope.parse(bad.body).error.code).toBe("bad_request");
    const anonymous = await client.command(
      "sessions.remove",
      { commandId: newCommandId(), sessionId: "s" },
      null,
    );
    expect(anonymous.status).toBe(401);
    expect(ErrorEnvelope.parse(anonymous.body).error.code).toBe("unauthenticated");
  });
});
