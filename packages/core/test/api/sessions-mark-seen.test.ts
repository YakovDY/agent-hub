/**
 * `POST /api/v1/commands/sessions.markSeen` (FB-26): the unseen marker set by a turn end,
 * cleared by the command for every client (`session.updated`), idempotent and monotonic,
 * written through to the store, and an unknown session refused.
 */
import {
  CommandRejected,
  type EventEnvelope,
  ProjectsRegisterAccepted,
  SessionsMarkSeenAccepted,
  SessionUpdatedData,
  Snapshot,
} from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentRow } from "../../src/providers/claude/agents-poller/row.ts";
import { loadSessions } from "../../src/store/sessions.ts";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";
import { type DeviceClient, newCommandId } from "../support/device-client.ts";
import { createSandbox, type Sandbox } from "../support/sandbox.ts";

describe("sessions.markSeen", () => {
  let api: TestApi;
  let sandbox: Sandbox;
  let client: DeviceClient;
  let root: string;
  let events: EventEnvelope[];

  beforeEach(async () => {
    sandbox = createSandbox("api-sessions-mark-seen");
    api = await createTestApi({ homeDir: sandbox.dir("home"), fakeClock: true });
    client = await pairedDevice(api);
    root = sandbox.dir("home/shop");
    const registered = await client.command("projects.register", {
      commandId: newCommandId(),
      path: root,
    });
    ProjectsRegisterAccepted.parse(registered.body);
    events = [];
    api.bus.subscribe((event) => events.push(event));
  });
  afterEach(async () => {
    await api.close();
    sandbox.remove();
  });

  function poll(status: string): void {
    const at = { wall: api.clock.now, mono: api.clock.now };
    api.apply({
      kind: "poll",
      rows: [
        {
          sessionId: "s1",
          cwd: root,
          kind: "interactive",
          startedAt: at.wall - 1000,
          pid: 100,
          status,
        },
      ] as AgentRow[],
      startedAt: at,
      endedAt: at,
    });
    api.clock.now += 2000;
  }

  function markSeen(turnEndAt: string, sessionId = "s1") {
    return client.command("sessions.markSeen", { commandId: newCommandId(), sessionId, turnEndAt });
  }

  async function unseen(): Promise<string | null | undefined> {
    const response = await client.http({
      method: "GET",
      url: "/api/v1/snapshot",
      token: client.token ?? "",
    });
    return Snapshot.parse(response.body).sessions.find((s) => s.sessionId === "s1")
      ?.unseenTurnEndAt;
  }

  function endTurn(): string {
    poll("busy");
    poll("idle");
    const unseenAt = api.roster.wireSession("s1")?.unseenTurnEndAt;
    if (!unseenAt) throw new Error("no marker");
    return unseenAt;
  }

  const stored = () => loadSessions(api.db).find((r) => r.sessionId === "s1");

  it("a turn end sets the marker (snapshot and session.updated); the command clears it for everyone", async () => {
    poll("idle");
    expect(await unseen()).toBeNull();
    events.length = 0;
    const turnEnd = endTurn();
    expect(await unseen()).toBe(turnEnd);
    const sets = events.filter((e) => e.type === "session.updated");
    expect(SessionUpdatedData.parse(sets.at(-1)?.data).session.unseenTurnEndAt).toBe(turnEnd);

    events.length = 0;
    const body = { commandId: newCommandId(), sessionId: "s1", turnEndAt: turnEnd };
    const first = await client.command("sessions.markSeen", body);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(SessionsMarkSeenAccepted.parse(first.body).status).toBe("accepted");
    expect(await unseen()).toBeNull();
    const cleared = events.filter((e) => e.type === "session.updated");
    expect(cleared).toHaveLength(1);
    expect(SessionUpdatedData.parse(cleared[0]?.data).session.unseenTurnEndAt).toBeNull();
    expect(stored()?.seenTurnEndAt).toBe(Date.parse(turnEnd));

    // Same commandId: the stored answer; a fresh command with the same value changes nothing.
    events.length = 0;
    expect((await client.command("sessions.markSeen", body)).body).toEqual(first.body);
    expect((await markSeen(turnEnd)).status).toBe(200);
    expect(events).toEqual([]);
  });

  it("never moves backwards: an older time keeps the seen point and the next unseen turn", async () => {
    poll("idle");
    const first = endTurn();
    await markSeen(first);
    const second = endTurn();
    expect(Date.parse(second)).toBeGreaterThan(Date.parse(first));
    expect(await unseen()).toBe(second);
    await markSeen(new Date(Date.parse(first) - 60_000).toISOString());
    expect(await unseen()).toBe(second);
    expect(stored()?.seenTurnEndAt).toBe(Date.parse(first));
    await markSeen(new Date(Date.parse(second) + 60_000).toISOString());
    expect(await unseen()).toBeNull();
  });

  it("is stored: both turn-end columns are written through", async () => {
    poll("idle");
    const turnEnd = endTurn();
    expect(stored()).toMatchObject({ lastTurnEndAt: Date.parse(turnEnd), seenTurnEndAt: null });
    await markSeen(turnEnd);
    expect(stored()).toMatchObject({
      lastTurnEndAt: Date.parse(turnEnd),
      seenTurnEndAt: Date.parse(turnEnd),
    });
  });

  it("refuses an unknown session and a malformed time", async () => {
    const unknown = await markSeen(new Date().toISOString(), "nope");
    expect(unknown.status).toBe(404);
    expect(CommandRejected.parse(unknown.body).error.code).toBe("session_not_found");
    const bad = await markSeen("yesterday");
    expect(bad.status).toBe(400);
  });
});
