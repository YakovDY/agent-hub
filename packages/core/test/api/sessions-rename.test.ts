/**
 * `POST /api/v1/commands/sessions.rename` (FB-57): the hub's own title tops the title
 * precedence, is validated and stored, reaches every client as `session.updated`, and clearing
 * it returns to Claude's title.
 */
import {
  CommandRejected,
  type EventEnvelope,
  ProjectsRegisterAccepted,
  SessionsRenameAccepted,
  SessionUpdatedData,
} from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentRow } from "../../src/providers/claude/agents-poller/row.ts";
import { loadSessions } from "../../src/store/sessions.ts";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";
import { type DeviceClient, newCommandId } from "../support/device-client.ts";
import { createSandbox, type Sandbox } from "../support/sandbox.ts";

describe("sessions.rename", () => {
  let api: TestApi;
  let sandbox: Sandbox;
  let client: DeviceClient;
  let root: string;
  let events: EventEnvelope[];

  beforeEach(async () => {
    sandbox = createSandbox("api-sessions-rename");
    api = await createTestApi({ homeDir: sandbox.dir("home"), fakeClock: true });
    client = await pairedDevice(api);
    root = sandbox.dir("home/shop");
    const registered = await client.command("projects.register", {
      commandId: newCommandId(),
      path: root,
    });
    ProjectsRegisterAccepted.parse(registered.body);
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
          status: "idle",
        },
      ] as AgentRow[],
      startedAt: at,
      endedAt: at,
    });
    events = [];
    api.bus.subscribe((event) => events.push(event));
  });
  afterEach(async () => {
    await api.close();
    sandbox.remove();
  });

  const rename = (title: string | null, sessionId = "s1") =>
    client.command("sessions.rename", { commandId: newCommandId(), sessionId, title });
  const wire = () => api.roster.wireSession("s1");
  const stored = () => loadSessions(api.db).find((r) => r.sessionId === "s1");

  function claudeTitle(customTitle: string): void {
    const at = { wall: api.clock.now, mono: api.clock.now };
    api.apply({ kind: "title", sessionId: "s1", customTitle, at });
  }

  it("sets the title above Claude's, stores it and announces it", async () => {
    claudeTitle("Claude title");
    expect(wire()?.title).toBe("Claude title");
    events.length = 0;
    const response = await rename("  Mine  ");
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(SessionsRenameAccepted.parse(response.body).status).toBe("accepted");
    expect(wire()).toMatchObject({ title: "Mine", hubTitle: "Mine" });
    expect(stored()?.hubTitle).toBe("Mine");
    const updated = events.filter((e) => e.type === "session.updated");
    expect(updated).toHaveLength(1);
    expect(SessionUpdatedData.parse(updated[0]?.data).session).toMatchObject({
      title: "Mine",
      hubTitle: "Mine",
    });
    // A later Claude title does not take the place.
    claudeTitle("Another Claude title");
    expect(wire()?.title).toBe("Mine");
  });

  it("clears with null or a blank title and falls back to Claude's title", async () => {
    claudeTitle("Claude title");
    await rename("Mine");
    for (const clear of [null, "   "]) {
      await rename("Mine");
      events.length = 0;
      expect((await rename(clear)).status).toBe(200);
      expect(wire()).toMatchObject({ title: "Claude title", hubTitle: null });
      expect(stored()?.hubTitle).toBeNull();
      expect(events.filter((e) => e.type === "session.updated")).toHaveLength(1);
    }
    // Clearing again changes nothing and announces nothing.
    events.length = 0;
    expect((await rename(null)).status).toBe(200);
    expect(events).toEqual([]);
  });

  it("refuses an over-long title and control characters, and an unknown session", async () => {
    for (const bad of ["x".repeat(121), "a\nb", "a\u0007b"]) {
      const response = await rename(bad);
      expect(response.status).toBe(400);
      expect(CommandRejected.parse(response.body).error.code).toBe("title_invalid");
    }
    expect(wire()?.hubTitle ?? null).toBeNull();
    expect((await rename("x".repeat(120))).status).toBe(200);
    const unknown = await rename("Mine", "nope");
    expect(unknown.status).toBe(404);
    expect(CommandRejected.parse(unknown.body).error.code).toBe("session_not_found");
  });
});
