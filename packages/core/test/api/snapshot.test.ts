import {
  DEFAULT_HEALTH,
  ErrorEnvelope,
  type Project,
  ProjectsRegisterAccepted,
  Snapshot,
} from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadSessions } from "../../src/store/sessions.ts";
import {
  createTestApi,
  pairedDevice,
  TEST_CORE_STARTED_AT,
  TEST_EPOCH,
  type TestApi,
} from "../support/api.ts";
import { type DeviceClient, newCommandId } from "../support/device-client.ts";
import { createSandbox, type Sandbox } from "../support/sandbox.ts";
import { type SeedSession, seedSession } from "../support/sessions.ts";

describe("GET /api/v1/snapshot", () => {
  let api: TestApi;
  let sandbox: Sandbox;
  let client: DeviceClient;

  beforeEach(async () => {
    sandbox = createSandbox("api-snapshot");
    api = await createTestApi({ homeDir: sandbox.dir("home"), fakeClock: true });
    client = await pairedDevice(api);
  });
  afterEach(async () => {
    await api.close();
    sandbox.remove();
  });

  async function snapshot(): Promise<Snapshot> {
    const response = await client.http({
      method: "GET",
      url: "/api/v1/snapshot",
      token: client.token ?? "",
    });
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    return Snapshot.parse(response.body);
  }

  it("is contract-valid with the defaults before any project", async () => {
    expect(await snapshot()).toEqual({
      epoch: TEST_EPOCH,
      seq: api.bus.seq,
      generatedAt: new Date(api.clock.now).toISOString(),
      core: {
        version: "0.1.0",
        startedAt: TEST_CORE_STARTED_AT,
        reconciledAt: TEST_CORE_STARTED_AT,
      },
      health: DEFAULT_HEALTH,
      projects: [],
      sessions: [],
      attention: [],
      subagents: [],
    });
    expect(DEFAULT_HEALTH).toEqual({
      agentsPoll: "ok",
      swttch: "absent",
      history: "ok",
      lastPollAt: null,
      lastHookAt: null,
    });
  });

  it("lists the projects at the seq of the last event; loaded rows outside the roster are not sessions", async () => {
    const projects = [];
    for (const name of ["shop", "blog"]) {
      sandbox.dir(`home/${name}`);
      const response = await client.command("projects.register", {
        commandId: newCommandId(),
        path: `~/${name}`,
      });
      projects.push(ProjectsRegisterAccepted.parse(response.body).result.project);
    }
    const first = projects[0];
    if (!first) throw new Error("no project");
    const now = api.clock.now;
    const seed = (sessionId: string, extra: Partial<SeedSession>) =>
      seedSession(api.db, {
        sessionId,
        projectId: first.projectId,
        cwd: first.rootPath,
        lastActivityAt: now,
        ...extra,
      });
    seed("s-live", { live: true });
    seed("s-removed", { live: true, removedAt: now - 10 });
    seed("s-aged", { live: false, lastActivityAt: now - 49 * 3_600_000 });
    // As the core does at boot: the roster loads what the store holds.
    api.roster.load(loadSessions(api.db), now);
    expect(api.roster.size).toBe(3);
    await client.command("projects.update", {
      commandId: newCommandId(),
      projectId: first.projectId,
      color: "#123456",
    });

    const result = await snapshot();
    expect(result.seq).toBe(api.bus.seq);
    expect(result.seq).toBeGreaterThanOrEqual(3);
    expect(result.projects.map((p) => [p.name, p.color])).toEqual([
      ["shop", "#123456"],
      ["blog", "#F76B15"],
    ]);
    expect(result.projects[1]).toEqual(projects[1]);
    expect(result.sessions.map((s) => [s.sessionId, s.projectId, s.relativeCwd])).toEqual([
      ["s-live", first.projectId, ""],
    ]);
  });

  async function registerProject(name: string): Promise<Project> {
    sandbox.dir(`home/${name}`);
    const response = await client.command("projects.register", {
      commandId: newCommandId(),
      path: `~/${name}`,
    });
    return ProjectsRegisterAccepted.parse(response.body).result.project;
  }

  function poll(rows: Array<Record<string, unknown>>) {
    const at = { wall: api.clock.now, mono: performance.now() };
    return api.apply({ kind: "poll", rows: rows as never, startedAt: at, endedAt: at });
  }

  it("lists roster sessions under their projects at the seq of their events", async () => {
    const shop = await registerProject("shop");
    const blog = await registerProject("blog");
    const sub = sandbox.dir("home/blog/posts");
    const outside = sandbox.dir("outside");
    poll([
      {
        cwd: shop.rootPath,
        kind: "interactive",
        startedAt: 1,
        pid: 11,
        sessionId: "s-shop",
        status: "busy",
        name: "<script>x</script>",
      },
      { cwd: sub, kind: "interactive", startedAt: 1, pid: 12, sessionId: "s-blog", status: "idle" },
      {
        cwd: outside,
        kind: "interactive",
        startedAt: 1,
        pid: 13,
        sessionId: "s-outside",
        status: "idle",
      },
    ]);
    const result = await snapshot();
    expect(result.seq).toBe(api.bus.seq);
    expect(result.health).toMatchObject({
      agentsPoll: "ok",
      lastPollAt: new Date(api.clock.now).toISOString(),
    });
    const byId = Object.fromEntries(result.sessions.map((s) => [s.sessionId, s]));
    expect(Object.keys(byId).sort()).toEqual(["s-blog", "s-shop"]);
    expect(byId["s-shop"]).toMatchObject({
      projectId: shop.projectId,
      relativeCwd: "",
      state: "working",
      title: null, // FB-5: the poll row name is never a title
      activity: { kind: "thinking", tool: null },
    });
    expect(byId["s-blog"]).toMatchObject({
      projectId: blog.projectId,
      relativeCwd: "posts",
      state: "idle",
    });
    expect(JSON.stringify(result)).not.toContain("s-outside");
    expect(JSON.stringify(result)).not.toContain(outside);

    // Gone sessions stay in the roster window as asleep; a removed one leaves the snapshot.
    poll([]);
    poll([]);
    const asleep = await snapshot();
    expect(asleep.sessions.map((s) => [s.sessionId, s.state, s.live]).sort()).toEqual([
      ["s-blog", "asleep", false],
      ["s-shop", "asleep", false],
    ]);
    api.clock.now += 49 * 3_600_000;
    await client.signIn();
    expect((await snapshot()).sessions).toEqual([]);
  });

  it("requires a device token", async () => {
    const response = await client.http({ method: "GET", url: "/api/v1/snapshot" });
    expect(response.status).toBe(401);
    expect(ErrorEnvelope.parse(response.body).error.code).toBe("unauthenticated");
  });
});
