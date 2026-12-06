/**
 * `GET /api/v1/projects/{projectId}/history` (story 1.9, criteria 5–7): contract-parsed pages,
 * the hub join, every error code (401, 400, 404, 503) and `health.history` with its
 * `health.updated` events. The transcript reader is a fake: no SDK, no `~/.claude`.
 */
import {
  ErrorEnvelope,
  type EventEnvelope,
  HealthUpdatedData,
  ProjectHistory,
  ProjectsRegisterAccepted,
  Snapshot,
} from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentRow } from "../../src/providers/claude/agents-poller/row.ts";
import type { HistoryEntry } from "../../src/providers/claude/transcript/index.ts";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";
import { type DeviceClient, type HttpResult, newCommandId } from "../support/device-client.ts";
import { createSandbox, type Sandbox } from "../support/sandbox.ts";

const DAY = 24 * 3_600_000;

describe("GET /api/v1/projects/:projectId/history", () => {
  let api: TestApi;
  let sandbox: Sandbox;
  let client: DeviceClient;
  let root: string;
  let projectId: string;
  let events: EventEnvelope[];

  beforeEach(async () => {
    sandbox = createSandbox("api-history");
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

  function get(path: string, token: string | undefined = client.token ?? undefined) {
    return client.http({ method: "GET", url: path, ...(token === undefined ? {} : { token }) });
  }

  function history(query = "", id = projectId): Promise<HttpResult> {
    return get(`/api/v1/projects/${id}/history${query}`);
  }

  function entry(sessionId: string, ageMs: number, extra: Partial<HistoryEntry> = {}) {
    const lastModified = api.clock.now - ageMs;
    const title = extra.title === undefined ? `Title ${sessionId}` : extra.title;
    return {
      sessionId,
      title,
      customTitle: title,
      summary: null,
      lastModified,
      createdAt: lastModified - 60_000,
      gitBranch: "main",
      cwd: root,
      ...extra,
    };
  }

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

  function expectError(result: HttpResult, status: number, code: string): void {
    expect(result.status, JSON.stringify(result.body)).toBe(status);
    expect(ErrorEnvelope.parse(result.body).error.code).toBe(code);
  }

  it("lists not-live sessions of the root and known subfolders, newest first, joined with the hub", async () => {
    const sub = sandbox.dir("home/shop/pkg");
    poll([
      { sessionId: "s-live", pid: 101 },
      { sessionId: "s-sub", cwd: sub, pid: 102 },
      { sessionId: "s-removed", pid: 103 },
    ]);
    await client.command("sessions.remove", { commandId: newCommandId(), sessionId: "s-removed" });
    api.deadPids.add(102);
    api.deadPids.add(103);
    poll([{ sessionId: "s-live", pid: 101 }]);
    api.reader.set(root, [
      entry("s-live", 1000),
      entry("s-removed", 5 * 60_000),
      entry("s-unknown", DAY, { title: "x".repeat(200) }),
      entry("s-old", 91 * DAY),
    ]);
    api.reader.set(sub, [entry("s-sub", 2000, { cwd: sub, gitBranch: null })]);

    const response = await history();
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    const page = ProjectHistory.parse(response.body);
    expect(api.reader.calls.sort()).toEqual([root, sub].sort());
    expect(page.nextCursor).toBeNull();
    // s-removed and s-sub went asleep in the same poll: equal times order by sessionId.
    expect(page.items.map((i) => i.sessionId)).toEqual(["s-removed", "s-sub", "s-unknown"]);
    const [removed, subItem, unknown] = page.items;
    expect(subItem).toMatchObject({
      projectId,
      relativeCwd: "pkg",
      state: "asleep",
      removed: false,
      origin: "cli",
      gitBranch: null,
    });
    // The hub saw it later than the transcript changed: the later time wins.
    expect(Date.parse(subItem?.lastActivityAt ?? "")).toBeGreaterThan(api.clock.now - 2000 - 1);
    expect(removed).toMatchObject({ removed: true, state: "asleep", title: "Title s-removed" });
    expect(unknown).toMatchObject({
      origin: null,
      removed: false,
      state: "asleep",
      relativeCwd: "",
    });
    expect(unknown?.title).toHaveLength(200);
  });

  it("pages by limit and cursor (default 50)", async () => {
    api.reader.set(
      root,
      Array.from({ length: 53 }, (_, i) =>
        entry(`s-${String(i).padStart(2, "0")}`, (i + 1) * 1000),
      ),
    );
    const first = ProjectHistory.parse((await history()).body);
    expect(first.items).toHaveLength(50);
    expect(first.nextCursor).not.toBeNull();
    const rest = ProjectHistory.parse(
      (await history(`?cursor=${encodeURIComponent(first.nextCursor ?? "")}`)).body,
    );
    expect(rest.items.map((i) => i.sessionId)).toEqual(["s-50", "s-51", "s-52"]);
    expect(rest.nextCursor).toBeNull();
    const one = ProjectHistory.parse((await history("?limit=1")).body);
    expect(one.items.map((i) => i.sessionId)).toEqual(["s-00"]);
    const max = ProjectHistory.parse((await history("?limit=200")).body);
    expect(max.items).toHaveLength(53);
    // One SDK read set served all of these (cache 30 s).
    expect(api.reader.calls).toHaveLength(1);
  });

  it("answers 400 bad_request for a bad limit or cursor", async () => {
    for (const query of [
      "?limit=0",
      "?limit=201",
      "?limit=abc",
      "?limit=1.5",
      "?limit=-1",
      "?limit=1&limit=2",
      "?cursor=",
      "?cursor=not-a-cursor",
      `?cursor=${Buffer.from('{"t":"x","id":"a"}').toString("base64url")}`,
    ]) {
      expectError(await history(query), 400, "bad_request");
    }
    expect(api.reader.calls).toEqual([]);
  });

  it("answers 404 project_not_found without reading", async () => {
    expectError(await history("", "prj_01J9Z3K5V7X8Y9Z0A1B2C3D4E5"), 404, "project_not_found");
    expect(api.reader.calls).toEqual([]);
  });

  it("answers 503 history_unavailable with health.history failing, then ok on the next success", async () => {
    api.reader.failWith = new Error(`EACCES ${root}`);
    expectError(await history(), 503, "history_unavailable");
    const failing = events.filter((e) => e.type === "health.updated");
    expect(failing).toHaveLength(1);
    expect(HealthUpdatedData.parse(failing[0]?.data).health.history).toBe("failing");
    const snap = Snapshot.parse((await get("/api/v1/snapshot")).body);
    expect(snap.health.history).toBe("failing");
    // A second failure is not cached and publishes nothing new.
    expectError(await history(), 503, "history_unavailable");
    expect(api.reader.calls).toHaveLength(2);
    expect(events.filter((e) => e.type === "health.updated")).toHaveLength(1);

    api.reader.failWith = null;
    expect((await history()).status).toBe(200);
    const updates = events.filter((e) => e.type === "health.updated");
    expect(updates).toHaveLength(2);
    expect(HealthUpdatedData.parse(updates[1]?.data).health.history).toBe("ok");
    expect(api.logLines.join("")).not.toContain(root);
  });

  it("requires a device token", async () => {
    const anonymous = await client.http({
      method: "GET",
      url: `/api/v1/projects/${projectId}/history`,
    });
    expectError(anonymous, 401, "unauthenticated");
    expect(api.reader.calls).toEqual([]);
  });
});
