/**
 * `GET /api/v1/metrics/weekly` (story 1.10, criterion 5 and 8): contract-valid answers for the
 * current and a given week, 400 for a malformed week, 401 without a token, freshness of a
 * command with a socket connected, and a removed project's open wait closed censored.
 */
import {
  ErrorEnvelope,
  type EventEnvelope,
  ProjectsRegisterAccepted,
  WeeklyMetrics,
} from "@agent-hub/contract";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentRow } from "../../src/providers/claude/agents-poller/row.ts";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";
import { type HttpResult, newCommandId } from "../support/device-client.ts";
import { createSandbox, type Sandbox } from "../support/sandbox.ts";
import { authed, signedIn } from "../support/ws.ts";

const NOW = Date.parse("2026-12-02T12:00:00.000Z");

function expectError(result: HttpResult, status: number, code: string): void {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  expect(ErrorEnvelope.parse(result.body).error.code).toBe(code);
}

describe("GET /api/v1/metrics/weekly", { timeout: 15_000 }, () => {
  let api: TestApi;
  let sandbox: Sandbox | undefined;
  afterEach(async () => {
    await api?.close();
    sandbox?.remove();
    sandbox = undefined;
  });

  it("answers the current UTC week by default, valid against the contract; other keys are ignored", async () => {
    api = await createTestApi({ fakeClock: true });
    api.clock.now = NOW;
    const client = await pairedDevice(api);
    // An unflushed sample of this hour is included (the read flushes first).
    api.metrics.sampleFreshness({
      eventType: "session.updated",
      source: "hook:Stop",
      leftAt: NOW,
      sourceAt: NOW - 30,
    });
    api.db
      .prepare(
        "INSERT INTO metric_events (name, started_at, ended_at, detail) VALUES ('core.reconcile', ?, ?, 'start')",
      )
      .run(NOW - 5000, NOW - 4600);
    const answer = await client.http({
      method: "GET",
      url: "/api/v1/metrics/weekly?foo=bar",
      token: client.token ?? "",
    });
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    const weekly = WeeklyMetrics.parse(answer.body);
    expect(weekly).toMatchObject({
      week: "2026-W49",
      from: "2026-11-30T00:00:00.000Z",
      to: "2026-12-07T00:00:00.000Z",
      freshness: [
        {
          eventType: "session.updated",
          source: "hook:Stop",
          count: 1,
          p50Ms: 100,
          maxMs: 30,
          within2sPct: 100,
        },
      ],
      reconciles: [{ at: "2026-12-02T11:59:55.000Z", trigger: "start", durationMs: 400 }],
      waits: { count: 0, medianMs: null, p90Ms: null, censored: 0, byWaitingFor: [] },
    });

    const other = await client.http({
      method: "GET",
      url: "/api/v1/metrics/weekly?week=2026-W53",
      token: client.token ?? "",
    });
    expect(WeeklyMetrics.parse(other.body)).toMatchObject({
      week: "2026-W53",
      from: "2026-12-28T00:00:00.000Z",
      freshness: [],
      reconciles: [],
    });
  });

  it("refuses a malformed week with 400 bad_request and a missing token with 401", async () => {
    api = await createTestApi();
    const client = await pairedDevice(api);
    for (const week of ["2026-W1", "2026-W00", "2025-W53", "abc", "", "2026-W49&week=2026-W50"]) {
      expectError(
        await client.http({
          method: "GET",
          url: `/api/v1/metrics/weekly?week=${week}`,
          token: client.token ?? "",
        }),
        400,
        "bad_request",
      );
    }
    expectError(
      await client.http({ method: "GET", url: "/api/v1/metrics/weekly" }),
      401,
      "unauthenticated",
    );
  });

  it("a command's event, written to a connected socket, lands in a `command` freshness row", async () => {
    sandbox = createSandbox("api-metrics");
    api = await createTestApi({ listen: true, homeDir: sandbox.dir("home") });
    const client = await signedIn(api, "Mac");
    const { socket } = await authed(api, client.token ?? "");
    const registered = await client.command("projects.register", {
      commandId: newCommandId(),
      path: sandbox.dir("home/shop"),
    });
    expect(registered.status).toBe(200);
    await socket.next((f) => (f as EventEnvelope).type === "project.registered");
    const answer = await client.http({
      method: "GET",
      url: "/api/v1/metrics/weekly",
      token: client.token ?? "",
    });
    const weekly = WeeklyMetrics.parse(answer.body);
    expect(weekly.freshness).toEqual([
      expect.objectContaining({ eventType: "project.registered", source: "command", count: 1 }),
    ]);
    // `device.paired` has no source: never sampled.
    expect(weekly.freshness.some((row) => row.eventType === "device.paired")).toBe(false);
    socket.ws.close();
  });

  it("projects.remove closes its sessions' open waits as censored", async () => {
    sandbox = createSandbox("api-metrics-remove");
    api = await createTestApi({ homeDir: sandbox.dir("home") });
    const client = await pairedDevice(api);
    const root = sandbox.dir("home/shop");
    const registered = await client.command("projects.register", {
      commandId: newCommandId(),
      path: root,
    });
    const { projectId } = ProjectsRegisterAccepted.parse(registered.body).result.project;
    const at = { wall: Date.now(), mono: performance.now() };
    api.apply({
      kind: "poll",
      rows: [
        {
          cwd: root,
          kind: "interactive",
          startedAt: at.wall - 60_000,
          pid: 100,
          sessionId: "s-wait",
          status: "waiting",
          waitingFor: "permissionPrompt",
        },
      ] as AgentRow[],
      startedAt: at,
      endedAt: at,
      previousStartedAt: null,
    });
    expect(api.metrics.waits.openSessions()).toEqual(["s-wait"]);
    const removed = await client.command("projects.remove", {
      commandId: newCommandId(),
      projectId,
    });
    expect(removed.status).toBe(200);
    expect(api.metrics.waits.openSessions()).toEqual([]);
    const answer = await client.http({
      method: "GET",
      url: "/api/v1/metrics/weekly",
      token: client.token ?? "",
    });
    expect(WeeklyMetrics.parse(answer.body).waits).toEqual({
      count: 0,
      medianMs: null,
      p90Ms: null,
      censored: 1,
      byWaitingFor: [{ waitingFor: "permission_prompt", count: 0, medianMs: null }],
    });
  });
});
