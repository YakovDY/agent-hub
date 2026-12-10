/**
 * FB-24 over HTTP: `GET /api/v1/sessions/:sessionId/commands` (token, 404, the contract shape,
 * listing then cache, fallback to none) and `session.commands.changed` (no list in the event).
 * Synthetic command names only.
 */
import {
  type EventEnvelope,
  EventTypes,
  ProjectsRegisterAccepted,
  SessionCommands,
  SessionCommandsChangedEventData,
} from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";
import type { DeviceClient } from "../support/device-client.ts";
import { newCommandId } from "../support/device-client.ts";
import { createSandbox, type Sandbox } from "../support/sandbox.ts";

const S1 = "11111111-1111-4111-8111-111111111111";

describe("session commands route (FB-24)", () => {
  let api: TestApi;
  let sandbox: Sandbox;
  let client: DeviceClient;
  let projectRoot: string;

  beforeEach(async () => {
    sandbox = createSandbox("session-commands");
    api = await createTestApi({ homeDir: sandbox.dir("home") });
    client = await pairedDevice(api);
    sandbox.dir("home/shop/src");
    const registered = await client.command("projects.register", {
      commandId: newCommandId(),
      path: "~/shop",
    });
    projectRoot = ProjectsRegisterAccepted.parse(registered.body).result.project.rootPath;
    await api.hook({
      kind: "hook",
      event: "SessionStart",
      meta: { hook_event_name: "SessionStart", session_id: S1, cwd: projectRoot },
      fields: [],
      pid: null,
      at: { wall: Date.now(), mono: Date.now() },
    });
  });
  afterEach(async () => {
    await api.close();
    sandbox.remove();
  });

  const get = (id: string, token: string | null = client.token) =>
    client.http({
      method: "GET",
      url: `/api/v1/sessions/${id}/commands`,
      ...(token === null ? {} : { token }),
    });

  it("needs a token and a known session", async () => {
    expect((await get(S1, null)).status).toBe(401);
    expect((await get("22222222-2222-4222-8222-222222222222")).status).toBe(404);
  });

  it("lists once at the session's cwd, then serves the cache; the list is derived for the contract", async () => {
    const first = await get(S1);
    expect(first.status).toBe(200);
    const body = SessionCommands.parse(first.body);
    expect(body.source).toBe("listing");
    expect(body.commands).toEqual([
      { name: "synthetic-builtin", description: "A built-in", kind: "builtin" },
      { name: "synthetic-skill", description: "A synthetic skill", kind: "project" },
    ]);
    expect(api.listCalls).toHaveLength(1);
    expect(api.listCalls[0]?.cwd).toBe(projectRoot);
    expect(api.listing.has(api.listCalls[0]?.sessionId)).toBe(true);

    const second = SessionCommands.parse((await get(S1)).body);
    expect(second.source).toBe("cache");
    expect(api.listCalls).toHaveLength(1);
    // Never in the log (counts and sources only).
    expect(api.logLines.join("")).not.toContain("synthetic");
  });

  it("answers none, not an error, when the listing fails and no host list was seen", async () => {
    await api.close();
    api = await createTestApi({
      homeDir: sandbox.dir("home2"),
      listCommands: () => Promise.reject(new Error("no claude")),
    });
    client = await pairedDevice(api);
    sandbox.dir("home2/shop/src");
    const registered = await client.command("projects.register", {
      commandId: newCommandId(),
      path: "~/shop",
    });
    const root = ProjectsRegisterAccepted.parse(registered.body).result.project.rootPath;
    await api.hook({
      kind: "hook",
      event: "SessionStart",
      meta: { hook_event_name: "SessionStart", session_id: S1, cwd: root },
      fields: [],
      pid: null,
      at: { wall: Date.now(), mono: Date.now() },
    });
    const answer = SessionCommands.parse((await get(S1)).body);
    expect(answer).toEqual({ source: "none", fetchedAt: null, commands: [] });
  });

  it("publishes session.commands.changed with the session id and time, never the list", async () => {
    const events: EventEnvelope[] = [];
    api.bus.subscribe((event) => events.push(event));
    api.commands.hostReported(S1, {
      t: "commands",
      commands: [{ name: "synthetic-skill", description: "A synthetic skill" }],
      terminalOnly: null,
      at: "2026-12-09T10:00:00.000Z",
    });
    const changed = events.filter((e) => e.type === EventTypes.sessionCommandsChanged);
    expect(changed).toHaveLength(1);
    const data = SessionCommandsChangedEventData.parse(changed[0]?.data);
    expect(data.sessionId).toBe(S1);
    expect(JSON.stringify(changed[0])).not.toContain("synthetic");
  });
});
