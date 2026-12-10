/**
 * FB-50 over HTTP: the per-project settings on `Project`, `projects.update` with validation
 * and `project.updated`, a changed ignore list hiding and unhiding roster sessions, and the
 * auto-sweep job writing through and announcing `session.removed`.
 */
import {
  CommandRejected,
  DEFAULT_SLEEP_SWEEP_MS,
  type EventEnvelope,
  ProjectsRegisterAccepted,
  ProjectsUpdateAccepted,
  SessionRemovedData,
  Snapshot,
} from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runSleepSweep } from "../../src/domain/sleep-sweep.ts";
import { loadSessions } from "../../src/store/sessions.ts";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";
import { type DeviceClient, type HttpResult, newCommandId } from "../support/device-client.ts";
import { createSandbox, type Sandbox } from "../support/sandbox.ts";
import { seedSession } from "../support/sessions.ts";

const HOUR = 3_600_000;

describe("per-project idle and noise settings (FB-50)", () => {
  let api: TestApi;
  let sandbox: Sandbox;
  let client: DeviceClient;
  let root: string;
  let projectId: string;
  let events: EventEnvelope[];

  beforeEach(async () => {
    sandbox = createSandbox("api-idle-settings");
    api = await createTestApi({ homeDir: sandbox.dir("home"), fakeClock: true });
    client = await pairedDevice(api);
    root = sandbox.dir("home/shop");
    sandbox.dir("home/shop/sandbox");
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

  const update = (fields: Record<string, unknown>): Promise<HttpResult> =>
    client.command("projects.update", { commandId: newCommandId(), projectId, ...fields });

  function rejected(result: HttpResult, code: string): void {
    expect(result.status, JSON.stringify(result.body)).toBe(400);
    expect(CommandRejected.parse(result.body).error.code).toBe(code);
  }

  async function snapshotIds(): Promise<string[]> {
    const response = await client.http({
      method: "GET",
      url: "/api/v1/snapshot",
      token: client.token ?? "",
    });
    return Snapshot.parse(response.body).sessions.map((s) => s.sessionId);
  }

  it("registers with the defaults: no ignored folders, 24 hours, grouping on", async () => {
    const response = await client.http({
      method: "GET",
      url: "/api/v1/snapshot",
      token: client.token ?? "",
    });
    expect(Snapshot.parse(response.body).projects[0]).toMatchObject({
      ignoredFolders: [],
      sleepSweepMs: DEFAULT_SLEEP_SWEEP_MS,
      groupAsleep: true,
    });
  });

  it("updates each setting, normalises the folders and announces project.updated", async () => {
    const response = await update({
      ignoredFolders: ["./sandbox/", "e2e//runs", "sandbox"],
      sleepSweepMs: null,
      groupAsleep: false,
    });
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    const project = ProjectsUpdateAccepted.parse(response.body).result.project;
    expect(project).toMatchObject({
      ignoredFolders: ["sandbox", "e2e/runs"],
      sleepSweepMs: null,
      groupAsleep: false,
    });
    const updated = events.find((e) => e.type === "project.updated");
    expect(updated?.data).toMatchObject({ project: { ignoredFolders: ["sandbox", "e2e/runs"] } });
    // Another field alone leaves these as they were.
    const renamed = ProjectsUpdateAccepted.parse((await update({ name: "Shop" })).body).result
      .project;
    expect(renamed).toMatchObject({ sleepSweepMs: null, groupAsleep: false, name: "Shop" });
    // They survive a reload from the store.
    const snapshot = await client.http({
      method: "GET",
      url: "/api/v1/snapshot",
      token: client.token ?? "",
    });
    expect(Snapshot.parse(snapshot.body).projects[0]?.ignoredFolders).toEqual([
      "sandbox",
      "e2e/runs",
    ]);
  });

  it("refuses bad folders and bad durations with their codes and changes nothing", async () => {
    for (const bad of [["../x"], ["a/../../b"], ["/abs"], ["~/x"], [""], ["  "], ["a\0b"]]) {
      rejected(await update({ ignoredFolders: bad }), "ignored_folders_invalid");
    }
    rejected(
      await update({ ignoredFolders: Array.from({ length: 33 }, (_, i) => `d${i}`) }),
      "ignored_folders_invalid",
    );
    rejected(await update({ ignoredFolders: ["x".repeat(257)] }), "ignored_folders_invalid");
    for (const ms of [0, 59_999, 365 * 24 * HOUR + 1, -5]) {
      rejected(await update({ sleepSweepMs: ms }), "sleep_sweep_invalid");
    }
    expect((await update({ sleepSweepMs: 60_000 })).status).toBe(200);
    expect((await update({ sleepSweepMs: 365 * 24 * HOUR })).status).toBe(200);
    const row = api.db.prepare("SELECT ignored_folders FROM projects").get() as {
      ignored_folders: string;
    };
    expect(row.ignored_folders).toBe("[]");
    // A body with none of the fields is still a bad request.
    expect(
      (await client.command("projects.update", { commandId: newCommandId(), projectId })).status,
    ).toBe(400);
  });

  it("hides sessions that became ignored and brings them back when unignored", async () => {
    const now = api.clock.now;
    seedSession(api.db, {
      projectId,
      cwd: `${root}/sandbox`,
      sessionId: "noise",
      lastActivityAt: now - HOUR,
    });
    seedSession(api.db, { projectId, cwd: root, sessionId: "work", lastActivityAt: now - HOUR });
    api.roster.load(loadSessions(api.db), now);
    expect((await snapshotIds()).sort()).toEqual(["noise", "work"]);
    events.length = 0;
    expect((await update({ ignoredFolders: ["sandbox"] })).status).toBe(200);
    const removed = events.filter((e) => e.type === "session.removed");
    expect(removed.map((e) => SessionRemovedData.parse(e.data).sessionId)).toEqual(["noise"]);
    expect(await snapshotIds()).toEqual(["work"]);
    events.length = 0;
    expect((await update({ ignoredFolders: [] })).status).toBe(200);
    expect(events.filter((e) => e.type === "session.added")).toHaveLength(1);
    expect((await snapshotIds()).sort()).toEqual(["noise", "work"]);
  });

  describe("auto-sweep job", () => {
    function seedAsleep(): void {
      const now = api.clock.now;
      seedSession(api.db, {
        projectId,
        cwd: root,
        sessionId: "old",
        lastActivityAt: now - 30 * HOUR,
      });
      seedSession(api.db, { projectId, cwd: root, sessionId: "fresh", lastActivityAt: now - HOUR });
      api.roster.load(loadSessions(api.db), now);
    }
    const deps = () => ({
      roster: api.roster.store,
      db: api.db,
      bus: api.bus,
      log: api.log,
      openRequests: () => 0,
    });

    it("removes sessions asleep past the project's limit, writes through, announces", async () => {
      seedAsleep();
      events.length = 0;
      // stateSince equals lastActivityAt in the seed: "old" is 30 h asleep, "fresh" 1 h.
      expect(runSleepSweep(deps(), api.clock.now)).toBe(1);
      expect(events.map((e) => [e.type, SessionRemovedData.parse(e.data).sessionId])).toEqual([
        ["session.removed", "old"],
      ]);
      const row = api.db
        .prepare("SELECT removed_at FROM sessions WHERE session_id = 'old'")
        .get() as {
        removed_at: number | null;
      };
      expect(row.removed_at).toBe(api.clock.now);
      expect(await snapshotIds()).toEqual(["fresh"]);
      expect(runSleepSweep(deps(), api.clock.now)).toBe(0);
    });

    it("honours a changed limit and never", async () => {
      seedAsleep();
      expect((await update({ sleepSweepMs: null })).status).toBe(200);
      expect(runSleepSweep(deps(), api.clock.now + 1000 * HOUR)).toBe(0);
      expect((await update({ sleepSweepMs: 30 * 60_000 })).status).toBe(200);
      expect(runSleepSweep(deps(), api.clock.now)).toBe(2);
    });
  });
});
