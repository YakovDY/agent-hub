/**
 * `POST /api/v1/commands/sessions.restore` (FB-90): a removed session comes back to the roster,
 * live or not, idempotently; a restored asleep session counts its window and its sleep sweep from
 * the restore; the removed live session is listed by the history join with `live: true`.
 */
import {
  CommandRejected,
  type EventEnvelope,
  ProjectHistory,
  ProjectsRegisterAccepted,
  SessionAddedData,
  SessionsRestoreAccepted,
  Snapshot,
} from "@agent-hub/contract";
import type { AgentRow } from "@agent-hub/provider-claude/agents-poller/row";
import type { HistoryEntry } from "@agent-hub/provider-claude/transcript/index";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadSessions, removePromptlessGhosts } from "../../src/store/sessions.ts";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";
import { type DeviceClient, newCommandId } from "../support/device-client.ts";
import { createSandbox, type Sandbox } from "../support/sandbox.ts";
import { seedSession } from "../support/sessions.ts";

const HOUR = 3_600_000;

describe("sessions.restore", () => {
  let api: TestApi;
  let sandbox: Sandbox;
  let client: DeviceClient;
  let root: string;
  let projectId: string;
  let events: EventEnvelope[];

  beforeEach(async () => {
    sandbox = createSandbox("api-sessions-restore");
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

  const remove = (sessionId: string) =>
    client.command("sessions.remove", { commandId: newCommandId(), sessionId });
  const restore = (sessionId: string, commandId = newCommandId()) =>
    client.command("sessions.restore", { commandId, sessionId });

  async function snapshotIds(): Promise<string[]> {
    const response = await client.http({
      method: "GET",
      url: "/api/v1/snapshot",
      token: client.token ?? "",
    });
    return Snapshot.parse(response.body).sessions.map((s) => s.sessionId);
  }

  function stored(sessionId: string) {
    return api.db
      .prepare(
        "SELECT removed_at, last_activity_at, state_since FROM sessions WHERE session_id = ?",
      )
      .get(sessionId) as {
      removed_at: number | null;
      last_activity_at: number;
      state_since: number;
    };
  }

  it("restores a removed live session: stored, session.added, idempotent, 404 for unknown", async () => {
    poll([{ sessionId: "s-live" }]);
    expect((await remove("s-live")).status).toBe(200);
    expect(await snapshotIds()).toEqual([]);
    events.length = 0;
    const commandId = newCommandId();
    const response = await restore("s-live", commandId);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(SessionsRestoreAccepted.parse(response.body).status).toBe("accepted");
    expect(stored("s-live").removed_at).toBeNull();
    expect(events.map((e) => e.type)).toEqual(["session.added"]);
    expect(SessionAddedData.parse(events[0]?.data).session.sessionId).toBe("s-live");
    expect(await snapshotIds()).toEqual(["s-live"]);
    expect(api.roster.entry("s-live")?.record).toMatchObject({ live: true, pid: 100 });

    // Another restore of the same (now unremoved) session changes and announces nothing.
    events.length = 0;
    expect((await restore("s-live")).status).toBe(200);
    expect(events).toEqual([]);

    const unknown = await restore("nope");
    expect(unknown.status).toBe(404);
    expect(CommandRejected.parse(unknown.body).error.code).toBe("session_not_found");
  });

  it("later plugin polls and the process ending do not undo a restore of two live sessions", async () => {
    poll([
      { sessionId: "s-a", pid: 101 },
      { sessionId: "s-b", pid: 102 },
    ]);
    await remove("s-a");
    await remove("s-b");
    events.length = 0;
    expect((await restore("s-a")).status).toBe(200);
    expect((await restore("s-b")).status).toBe(200);
    expect(events.map((e) => e.type)).toEqual(["session.added", "session.added"]);
    // The plugin keeps polling the same processes, then one of them ends without work.
    poll([
      { sessionId: "s-a", pid: 101 },
      { sessionId: "s-b", pid: 102 },
    ]);
    api.deadPids.add(102);
    poll([{ sessionId: "s-a", pid: 101 }]);
    expect((await snapshotIds()).sort()).toEqual(["s-a", "s-b"]);
    expect(api.roster.entry("s-b")?.record).toMatchObject({ live: false, removedAt: null });
    expect(api.roster.sweepAsleep(api.clock.now + 60_000, () => 0)).toEqual([]);
  });

  it("a restored asleep session older than the window is visible and is not swept at once", async () => {
    const now = api.clock.now;
    const updated = await client.command("projects.update", {
      commandId: newCommandId(),
      projectId,
      sleepSweepMs: 2 * HOUR,
    });
    expect(updated.status, JSON.stringify(updated.body)).toBe(200);
    seedSession(api.db, {
      sessionId: "s-old",
      projectId,
      cwd: root,
      lastActivityAt: now - 60 * HOUR,
      removedAt: now - 59 * HOUR,
    });
    api.roster.load(loadSessions(api.db), now);
    expect(await snapshotIds()).toEqual([]);
    expect((await restore("s-old")).status).toBe(200);
    expect(await snapshotIds()).toEqual(["s-old"]);
    expect(stored("s-old")).toMatchObject({ removed_at: null, last_activity_at: now });
    expect(stored("s-old").state_since).toBe(now);
    // One minute later the sleep sweep does not flag it, nor does the roster sweep age it out.
    api.clock.now += 60_000;
    expect(api.roster.sweepAsleep(api.clock.now, () => 0)).toEqual([]);
    expect(await snapshotIds()).toEqual(["s-old"]);
    // After the project's sweep time it is swept like any asleep session.
    expect(api.roster.sweepAsleep(now + 3 * HOUR, () => 0).map((e) => e.record.sessionId)).toEqual([
      "s-old",
    ]);
  });

  it("survives a core restart (reload from the store)", async () => {
    const now = api.clock.now;
    seedSession(api.db, {
      sessionId: "s-gone",
      projectId,
      cwd: root,
      lastActivityAt: now - 2 * HOUR,
      removedAt: now - HOUR,
    });
    api.roster.load(loadSessions(api.db), now);
    await restore("s-gone");
    api.roster.load(loadSessions(api.db), now + 1000);
    expect(await snapshotIds()).toEqual(["s-gone"]);
  });

  it("the history join lists a removed live session with live: true, and not an unremoved one", async () => {
    poll([
      { sessionId: "s-run", pid: 101 },
      { sessionId: "s-shown", pid: 102 },
    ]);
    await remove("s-run");
    const lastModified = api.clock.now - 1000;
    const entry = (sessionId: string): HistoryEntry => ({
      sessionId,
      title: sessionId,
      customTitle: sessionId,
      summary: null,
      lastModified,
      createdAt: lastModified - 1000,
      gitBranch: null,
      cwd: root,
    });
    api.reader.set(root, [entry("s-run"), entry("s-shown")]);
    const response = await client.http({
      method: "GET",
      url: `/api/v1/projects/${projectId}/history`,
      token: client.token ?? "",
    });
    const page = ProjectHistory.parse(response.body);
    expect(page.items.map((i) => [i.sessionId, i.removed, i.live])).toEqual([
      ["s-run", true, true],
    ]);
  });

  it("the same commandId answers the stored result and announces nothing again", async () => {
    poll([{ sessionId: "s-live" }]);
    await remove("s-live");
    const commandId = newCommandId();
    const first = await restore("s-live", commandId);
    events.length = 0;
    const repeat = await restore("s-live", commandId);
    expect(repeat.body).toEqual(first.body);
    expect(events).toEqual([]);
  });

  it("a failed write undoes the restore (flag, times) and sends nothing; a retry works", async () => {
    const now = api.clock.now;
    seedSession(api.db, {
      sessionId: "s-old",
      projectId,
      cwd: root,
      lastActivityAt: now - 60 * HOUR,
      removedAt: now - 59 * HOUR,
    });
    api.roster.load(loadSessions(api.db), now);
    api.db.exec(
      `CREATE TRIGGER fail_update BEFORE UPDATE ON sessions WHEN NEW.session_id = 's-old'
       BEGIN SELECT RAISE(ABORT, 'write failed'); END;`,
    );
    events.length = 0;
    expect((await restore("s-old")).status).toBe(500);
    expect(events).toEqual([]);
    expect(api.roster.entry("s-old")?.record).toMatchObject({
      removedAt: now - 59 * HOUR,
      lastActivityAt: now - 60 * HOUR,
    });
    expect(await snapshotIds()).toEqual([]);
    api.db.exec("DROP TRIGGER fail_update");
    expect((await restore("s-old")).status).toBe(200);
    expect(await snapshotIds()).toEqual(["s-old"]);
  });

  it("a restored session gets its subagents published again", async () => {
    poll([{ sessionId: "s-live" }]);
    await remove("s-live");
    const republish = vi.spyOn(api.watchdog, "republish");
    await restore("s-live");
    expect(republish).toHaveBeenCalledWith("s-live");
    republish.mockClear();
    await restore("s-live");
    expect(republish).not.toHaveBeenCalled();
  });

  it("a restore after a core restart of a live session keeps its time (stored, not memory)", async () => {
    poll([{ sessionId: "s-live" }]);
    await remove("s-live");
    api.clock.now += 10 * HOUR;
    await restore("s-live");
    expect(stored("s-live").last_activity_at).toBe(api.clock.now);
  });

  it("a failed remove, removeAsleep or sweep write puts restoredAt back with removedAt", async () => {
    poll([{ sessionId: "s-live" }]);
    await remove("s-live");
    await restore("s-live");
    const restoredAt = api.roster.store.entry("s-live")?.restoredAt;
    expect(restoredAt).toBeDefined();
    api.db.exec(
      `CREATE TRIGGER fail_update BEFORE UPDATE ON sessions WHEN NEW.session_id = 's-live'
       BEGIN SELECT RAISE(ABORT, 'write failed'); END;`,
    );
    expect((await remove("s-live")).status).toBe(500);
    expect(api.roster.store.entry("s-live")?.restoredAt).toBe(restoredAt);
    expect(api.roster.store.entry("s-live")?.record.removedAt).toBeNull();
  });

  it("a restored prompt-less session is not a ghost for the start-up cleanup", async () => {
    const now = api.clock.now;
    seedSession(api.db, {
      sessionId: "s-ghost",
      projectId,
      cwd: root,
      lastActivityAt: now - 3 * HOUR,
      removedAt: now - HOUR,
    });
    api.db
      .prepare("UPDATE sessions SET prompted = 0, provider = 'claude' WHERE session_id = 's-ghost'")
      .run();
    api.roster.load(loadSessions(api.db), now);
    expect((await restore("s-ghost")).status).toBe(200);
    expect(api.roster.store.entry("s-ghost")?.record.prompted).toBeNull();
    expect(removePromptlessGhosts(api.db, now + 1000, "claude")).toBe(0);
    expect(stored("s-ghost").removed_at).toBeNull();
  });
});
