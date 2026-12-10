/**
 * `POST /api/v1/commands/sessions.removeAsleep` (FB-13): the count, `session.removed {user}`
 * for visible sessions only, 404, idempotent repeat, the snapshot afterwards, and the window.
 */
import {
  CommandRejected,
  type EventEnvelope,
  ProjectHistory,
  ProjectsRegisterAccepted,
  SessionRemovedData,
  SessionsRemoveAsleepAccepted,
  Snapshot,
} from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadSessions } from "../../src/store/sessions.ts";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";
import { type DeviceClient, type HttpResult, newCommandId } from "../support/device-client.ts";
import { createSandbox, type Sandbox } from "../support/sandbox.ts";
import { seedSession } from "../support/sessions.ts";

const HOUR = 3_600_000;

describe("sessions.removeAsleep", () => {
  let api: TestApi;
  let sandbox: Sandbox;
  let client: DeviceClient;
  let root: string;
  let projectId: string;
  let events: EventEnvelope[];

  beforeEach(async () => {
    sandbox = createSandbox("api-sessions-remove-asleep");
    api = await createTestApi({
      homeDir: sandbox.dir("home"),
      fakeClock: true,
      rosterWindowMs: 24 * HOUR,
    });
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

  function removeAsleep(id: string, commandId = newCommandId()): Promise<HttpResult> {
    return client.command("sessions.removeAsleep", { commandId, projectId: id });
  }

  async function snapshotIds(): Promise<string[]> {
    const response = await client.http({
      method: "GET",
      url: "/api/v1/snapshot",
      token: client.token ?? "",
    });
    return Snapshot.parse(response.body).sessions.map((s) => s.sessionId);
  }

  function seed(): void {
    const now = api.clock.now;
    const base = { projectId, cwd: root };
    seedSession(api.db, { ...base, sessionId: "a1", lastActivityAt: now - HOUR });
    seedSession(api.db, { ...base, sessionId: "a2", lastActivityAt: now - 2 * HOUR });
    seedSession(api.db, { ...base, sessionId: "e1", lastActivityAt: now - HOUR });
    api.db.prepare("UPDATE sessions SET state = 'ended' WHERE session_id = 'e1'").run();
    seedSession(api.db, { ...base, sessionId: "old", lastActivityAt: now - 30 * HOUR });
    seedSession(api.db, {
      ...base,
      sessionId: "gone",
      lastActivityAt: now - HOUR,
      removedAt: now - 1000,
    });
    seedSession(api.db, { ...base, sessionId: "live", lastActivityAt: now - HOUR, live: true });
    api.roster.load(loadSessions(api.db), now);
  }

  it("flags asleep and ended sessions, keeps live ones, emits events for visible ones", async () => {
    seed();
    expect((await snapshotIds()).sort()).toEqual(["a1", "a2", "e1", "live"]);
    events.length = 0;
    const commandId = newCommandId();
    const response = await removeAsleep(projectId, commandId);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(SessionsRemoveAsleepAccepted.parse(response.body).result).toEqual({ removed: 4 });
    expect(events.map((e) => [e.type, SessionRemovedData.parse(e.data).sessionId]).sort()).toEqual([
      ["session.removed", "a1"],
      ["session.removed", "a2"],
      ["session.removed", "e1"],
    ]);
    expect(await snapshotIds()).toEqual(["live"]);
    for (const id of ["a1", "a2", "e1", "old"]) {
      const row = api.db
        .prepare("SELECT removed_at FROM sessions WHERE session_id = ?")
        .get(id) as {
        removed_at: number | null;
      };
      expect(row.removed_at, id).toBe(api.clock.now);
    }

    const at = api.clock.now;
    api.reader.set(root, [
      {
        sessionId: "a1",
        title: "a1",
        customTitle: "a1",
        summary: null,
        lastModified: at - HOUR,
        createdAt: at - 2 * HOUR,
        gitBranch: null,
        cwd: root,
      },
      {
        sessionId: "old",
        title: "old",
        customTitle: "old",
        summary: null,
        lastModified: at - 30 * HOUR,
        createdAt: at - 31 * HOUR,
        gitBranch: null,
        cwd: root,
      },
    ]);
    const historyResponse = await client.http({
      method: "GET",
      url: `/api/v1/projects/${projectId}/history`,
      token: client.token ?? "",
    });
    expect(historyResponse.status, JSON.stringify(historyResponse.body)).toBe(200);
    const items = ProjectHistory.parse(historyResponse.body).items;
    expect(items.map((i) => [i.sessionId, i.removed])).toEqual([
      ["a1", true],
      ["old", true],
    ]);

    events.length = 0;
    const repeat = await removeAsleep(projectId, commandId);
    expect(repeat.body).toEqual(response.body);
    expect(events).toEqual([]);
  });

  it("answers removed: 0 when nothing is asleep", async () => {
    const response = await removeAsleep(projectId);
    expect(SessionsRemoveAsleepAccepted.parse(response.body).result).toEqual({ removed: 0 });
    expect(events).toEqual([]);
  });

  it("a failed write restores every flag and sends no event", async () => {
    seed();
    api.db.exec(
      `CREATE TRIGGER fail_update BEFORE UPDATE ON sessions WHEN NEW.session_id = 'e1'
       BEGIN SELECT RAISE(ABORT, 'write failed'); END;`,
    );
    events.length = 0;
    const response = await removeAsleep(projectId);
    expect(response.status).toBe(500);
    expect(events).toEqual([]);
    api.db.exec("DROP TRIGGER fail_update");
    expect((await snapshotIds()).sort()).toEqual(["a1", "a2", "e1", "live"]);
    const flagged = api.db
      .prepare("SELECT COUNT(*) AS n FROM sessions WHERE removed_at IS NOT NULL")
      .get() as { n: number };
    expect(flagged.n).toBe(1);
    const retry = await removeAsleep(projectId);
    expect(SessionsRemoveAsleepAccepted.parse(retry.body).result).toEqual({ removed: 4 });
  });

  it("rejects an unknown project", async () => {
    const response = await removeAsleep("prj_missing");
    expect(response.status).toBe(404);
    expect(CommandRejected.parse(response.body).error.code).toBe("project_not_found");
  });

  it("the window hides a session 25 h old and keeps one 23 h old", async () => {
    const now = api.clock.now;
    const base = { projectId, cwd: root };
    seedSession(api.db, { ...base, sessionId: "w23", lastActivityAt: now - 23 * HOUR });
    seedSession(api.db, { ...base, sessionId: "w25", lastActivityAt: now - 25 * HOUR });
    api.roster.load(loadSessions(api.db), now);
    expect(await snapshotIds()).toEqual(["w23"]);
  });
});
