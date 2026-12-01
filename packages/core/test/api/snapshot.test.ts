import {
  DEFAULT_HEALTH,
  ErrorEnvelope,
  ProjectsRegisterAccepted,
  Snapshot,
} from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createTestApi,
  pairedDevice,
  TEST_CORE_STARTED_AT,
  TEST_EPOCH,
  type TestApi,
} from "../support/api.ts";
import { type DeviceClient, newCommandId } from "../support/device-client.ts";
import { createSandbox, type Sandbox } from "../support/sandbox.ts";
import { seedSession } from "../support/sessions.ts";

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
    });
    expect(DEFAULT_HEALTH).toEqual({
      agentsPoll: "ok",
      swttch: "absent",
      history: "ok",
      lastPollAt: null,
      lastHookAt: null,
    });
  });

  it("lists the projects at the seq of the last event, and no sessions", async () => {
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
    seedSession(api.db, {
      sessionId: "s-live",
      projectId: first.projectId,
      live: true,
      lastActivityAt: api.clock.now,
    });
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
    expect(result.sessions).toEqual([]);
  });

  it("requires a device token", async () => {
    const response = await client.http({ method: "GET", url: "/api/v1/snapshot" });
    expect(response.status).toBe(401);
    expect(ErrorEnvelope.parse(response.body).error.code).toBe("unauthenticated");
  });
});
