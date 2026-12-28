/**
 * FB-83: what a `core` device (another hub) may reach. The tables deny by default, so this file
 * also walks every registered route and every command for one nobody decided on; and depth one
 * (AD-125): nothing of another machine leaves towards a `core` device.
 */
import {
  CloseCodes,
  COMMANDS,
  type CommandName,
  CommandNames,
  Device,
  EVENTS,
  EventTypes,
  GATEWAY_ROAD,
  type Meta,
  PairResponse,
  ROUTES,
  Snapshot,
  SOCKET,
} from "@agent-hub/contract";
import { afterEach, describe, expect, it } from "vitest";
import {
  COMMAND_ACCESS,
  coreAccess,
  coreMayCall,
  EVENT_ACCESS,
  PUBLIC_ROUTES,
  ROAD_ROUTE,
  ROUTE_ACCESS,
  UNSERVED_COMMANDS,
} from "../../src/api/access.ts";
import { LARGE_BODY_LIMIT_BYTES, LARGE_BODY_PATHS } from "../../src/api/body-limits.ts";
import {
  eventAsCore,
  eventForCore,
  type Foreign,
  foreignFrom,
  snapshotForCore,
} from "../../src/api/depth.ts";
import { DEFAULT_WS_TIMINGS, WS_MAX_PAYLOAD_BYTES } from "../../src/api/events-socket.ts";
import { createTestApi, META, pairedDevice, TEST_EPOCH, type TestApi } from "../support/api.ts";
import { DeviceClient, fetchHttp, newCommandId } from "../support/device-client.ts";
import { authed, signedIn } from "../support/ws.ts";

const PORTS = {
  remote: {
    current: () => ({ origin: null, managed: false }),
    enable: async () => ({ ok: false, problem: { reason: "cli_missing", fix: null } }),
    disable: async () => ({ ok: false, problem: { reason: "not_managed", fix: null } }),
  },
  launch: { candidates: async () => ({ providers: [] }) },
  usage: { get: () => null, has: () => false, refresh: async () => null },
  sessionContext: async () => null,
  machines: {
    list: () => ({ items: [], pairings: [] }),
    discover: async () => ({ hubs: [], silent: [], problem: null }),
    pair: async () => ({}),
    cancelPairing: () => {},
    rename: () => ({}),
    reconnect: () => ({}),
    remove: async () => ({}),
  },
  machineProjects: {
    folders: async () => ({}),
    register: async () => ({}),
    requestRights: async () => {},
  },
  gateway: { ownCoreId: null, links: () => [], onUnlinked: () => () => {} },
  deviceName: { current: () => ({}), set: () => {} },
  updates: {
    status: () => ({}),
    check: async () => ({}),
    install: async () => ({}),
    rollback: async () => ({}),
    configure: () => ({}),
  },
} as never;

/** The commands that have a route. */
const served = Object.entries(COMMAND_ACCESS).filter(
  ([name]) => !UNSERVED_COMMANDS.has(name as CommandName),
);

/** A route pattern with its parameters filled in. */
function concrete(route: string): string {
  return route.replace(/:[A-Za-z]+/g, "x");
}

async function coreDevice(api: TestApi, listen = false): Promise<DeviceClient> {
  const http = listen ? fetchHttp(`http://${api.host}`) : api.http;
  const client = await DeviceClient.create(http);
  const response = await http({
    method: "POST",
    url: "/api/v1/pair",
    body: {
      code: api.auth.createPairingCode(api.port()).code,
      name: "Other hub",
      publicKey: client.publicKey,
      role: "core",
    },
  });
  const { device } = PairResponse.parse(response.body);
  expect(device.role).toBe("core");
  client.deviceId = device.deviceId;
  await client.signIn();
  return client;
}

describe("roles (AD-121)", () => {
  let api: TestApi;
  afterEach(() => api?.close());

  it("has a decision for every registered route and every command, and none that is stale", async () => {
    const routes = new Set<string>();
    api = await createTestApi({
      ...(PORTS as object),
      onRoute: (method, url) => {
        if (method !== "HEAD" && url.startsWith("/api/")) routes.add(`${method} ${url}`);
      },
    });
    const commands = new Set<string>();
    const undecided: string[] = [];
    // FB-116: the road is no route of its own; it has one rule for every method.
    const road = [...routes].filter((route) => route.endsWith(` ${ROAD_ROUTE}`));
    expect(road.map((route) => route.split(" ")[0]).sort()).toEqual([
      "DELETE",
      "GET",
      "PATCH",
      "POST",
      "PUT",
    ]);
    for (const route of road) {
      const [method = ""] = route.split(" ");
      expect([method, coreMayCall(method, ROAD_ROUTE)]).toEqual([method, false]);
      expect([method, coreMayCall(method, ROAD_ROUTE, ["projects"])]).toEqual([method, false]);
      expect([method, coreMayCall(method, ROAD_ROUTE, ["gateway"])]).toEqual([method, true]);
      routes.delete(route);
    }
    for (const route of routes) {
      const command = /^POST \/api\/v1\/commands\/(.+)$/.exec(route)?.[1];
      if (command !== undefined) {
        commands.add(command);
        if (!Object.hasOwn(COMMAND_ACCESS, command)) undecided.push(route);
      } else if (!PUBLIC_ROUTES.has(route) && !Object.hasOwn(ROUTE_ACCESS, route)) {
        undecided.push(route);
      }
    }
    expect(undecided).toEqual([]);
    expect([...commands].sort()).toEqual(
      Object.values(CommandNames)
        .filter((name) => !UNSERVED_COMMANDS.has(name))
        .sort(),
    );
    const stale = [...Object.keys(ROUTE_ACCESS), ...PUBLIC_ROUTES].filter(
      (key) => !routes.has(key),
    );
    expect(stale).toEqual([]);
    expect(Object.keys(EVENT_ACCESS).sort()).toEqual(Object.values(EventTypes).sort());
    expect(coreMayCall("GET", "/api/v1/something-new")).toBe(false);
    expect(coreMayCall("POST", "/api/v1/commands/something.new")).toBe(false);
  });

  it("refuses a core device everything that is a person's, and lets it read what is listed", async () => {
    api = await createTestApi(PORTS as object);
    const core = await coreDevice(api);
    const call = (method: string, url: string) =>
      core.http({
        method: method as "GET",
        url: concrete(url),
        token: core.token ?? "",
        ...(method === "POST" ? { body: {} } : {}),
      });
    for (const [key, access] of Object.entries(ROUTE_ACCESS)) {
      const [method = "", url = ""] = key.split(" ");
      // Uploads check their own headers and DELETE is not in the test transport.
      if (method === "DELETE") continue;
      const { status, body } = await call(method, url);
      if (access !== "core") expect([key, status]).toEqual([key, 403]);
      else expect([key, status, body]).not.toEqual([key, 403, body]);
    }
    for (const [name, access] of served) {
      const { status } = await core.command(name, { commandId: newCommandId() });
      // A listed command gets as far as its body schema.
      expect([name, status]).toEqual([name, access === "core" ? 400 : 403]);
    }
  });

  it("asks every token route for a token, and refuses a person's HEAD to a core device", async () => {
    api = await createTestApi(PORTS as object);
    const core = await coreDevice(api);
    const keys = [
      ...Object.keys(ROUTE_ACCESS),
      ...served.map(([name]) => `POST /api/v1/commands/${name}`),
    ];
    for (const key of keys) {
      const [method = "", url = ""] = key.split(" ");
      const call = (verb: string, headers: Record<string, string> = {}) =>
        api.app.inject({
          method: verb as "GET",
          url: concrete(url),
          headers: { host: api.host, ...headers },
        });
      expect([key, (await call(method)).statusCode]).toEqual([key, 401]);
      if ((ROUTE_ACCESS[key] ?? "core") === "core") continue;
      const authorization = `Bearer ${core.token}`;
      const verbs = method === "GET" ? ["GET", "HEAD"] : [method];
      for (const verb of verbs) {
        expect([key, verb, (await call(verb, { authorization })).statusCode]).toEqual([
          key,
          verb,
          403,
        ]);
      }
    }
  });

  it("lets a core device revoke itself only", async () => {
    api = await createTestApi();
    const person = await pairedDevice(api);
    const core = await coreDevice(api);
    const other = await core.command(CommandNames.devicesRevoke, {
      commandId: newCommandId(),
      deviceId: person.deviceId,
    });
    expect(other.status).toBe(403);
    expect((await person.listDevices()).map((d) => Device.parse(d).role)).toEqual([
      undefined,
      "core",
    ]);
    const self = await core.command(CommandNames.devicesRevoke, {
      commandId: newCommandId(),
      deviceId: core.deviceId,
    });
    expect(self.status).toBe(200);
    const after = await core.http({
      method: "GET",
      url: "/api/v1/snapshot",
      token: core.token ?? "",
    });
    expect(after.status).toBe(401);
  });

  it("applies a changed role to a token already issued", async () => {
    api = await createTestApi();
    const client = await pairedDevice(api);
    expect((await client.listDevicesRaw()).status).toBe(200);
    api.db.prepare("UPDATE devices SET role = 'core' WHERE id = ?").run(client.deviceId);
    expect((await client.listDevicesRaw()).status).toBe(403);
  });
});

describe("the description in the contract (routes.ts)", () => {
  it("lists every registered route and command, and no other", async () => {
    const routes = new Set<string>();
    const commands = new Map<string, { schema: unknown; bodyLimit: number | undefined }>();
    const api = await createTestApi({
      ...(PORTS as object),
      onRoute: (method, url) => {
        if (method !== "HEAD" && url.startsWith("/api/")) routes.add(`${method} ${url}`);
      },
      onCommand: (name, schema, bodyLimit) => commands.set(name, { schema, bodyLimit }),
    });
    const described = [
      ...Object.keys(ROUTES),
      ...Object.keys(COMMANDS).map((name) => `POST /api/v1/commands/${name}`),
    ];
    const own = [...routes].filter((route) => !route.endsWith(` ${ROAD_ROUTE}`));
    expect(own.sort()).toEqual(described.sort());
    expect(GATEWAY_ROAD.path).toBe(ROAD_ROUTE);
    expect(GATEWAY_ROAD.access).toBe(coreAccess("GET", ROAD_ROUTE));
    expect([...commands.keys()].sort()).toEqual(Object.keys(COMMANDS).sort());
    for (const [name, command] of Object.entries(COMMANDS)) {
      const registered = commands.get(name);
      // The very schema the core parses with, so the two cannot drift apart.
      expect([name, registered?.schema === command.body]).toEqual([name, true]);
      const large = "largeBody" in command;
      expect([name, LARGE_BODY_PATHS.has(`/api/v1/commands/${name}`)]).toEqual([name, large]);
      expect([name, registered?.bodyLimit]).toEqual([
        name,
        large ? LARGE_BODY_LIMIT_BYTES : undefined,
      ]);
    }
    await api.close();
  });

  it("says who may call as access.ts decides it", () => {
    for (const [key, route] of Object.entries(ROUTES)) {
      const enforced = PUBLIC_ROUTES.has(key) ? "public" : ROUTE_ACCESS[key];
      expect([key, route.access]).toEqual([key, enforced]);
      expect([key, route.auth]).toEqual([key, PUBLIC_ROUTES.has(key) ? "none" : "device"]);
    }
    for (const [name, command] of Object.entries(COMMANDS)) {
      expect([name, command.access]).toEqual([name, COMMAND_ACCESS[name as CommandName]]);
    }
    expect(Object.keys(EVENTS).sort()).toEqual(Object.keys(EVENT_ACCESS).sort());
    for (const [type, event] of Object.entries(EVENTS)) {
      expect([type, event.access]).toEqual([type, EVENT_ACCESS[type as keyof typeof EVENTS]]);
    }
  });

  it("states the limits and close codes of the socket as the core has them", () => {
    const { maxSubscriptions: _, maxIncomingFrameBytes, ...timings } = SOCKET.limits;
    expect(timings).toEqual(DEFAULT_WS_TIMINGS);
    expect(maxIncomingFrameBytes).toBe(WS_MAX_PAYLOAD_BYTES);
    for (const code of Object.values(CloseCodes)) {
      expect(Object.keys(SOCKET.closeCodes)).toContain(String(code));
    }
  });
});

describe("the projects right (FB-104)", () => {
  it("opens folders and registration to a core device only with the right", () => {
    for (const [method, route] of [
      ["GET", "/api/v1/folders"],
      ["HEAD", "/api/v1/folders"],
      ["POST", "/api/v1/commands/projects.register"],
    ] as const) {
      expect([route, coreMayCall(method, route)]).toEqual([route, false]);
      expect([route, coreMayCall(method, route, ["projects"])]).toEqual([route, true]);
    }
    // No right opens what is a person's: depth one (AD-125).
    for (const [method, route] of [
      ["GET", "/api/v1/machines/:id/folders"],
      ["POST", "/api/v1/commands/machines.registerProject"],
      ["POST", "/api/v1/commands/machines.requestRights"],
      ["POST", "/api/v1/commands/devices.setRights"],
      ["POST", "/api/v1/commands/projects.remove"],
    ] as const) {
      expect([route, coreMayCall(method, route, ["projects"])]).toEqual([route, false]);
    }
  });
});

const FOREIGN: Foreign = {
  provider: (id) => id === "pc",
  session: (id) => id.startsWith("pc:"),
  project: (id) => id === "prj_far",
};

const AT = "2026-12-22T10:00:00.000Z";

describe("depth one (AD-125)", () => {
  let api: TestApi;
  afterEach(() => api?.close());

  const event = (type: string, data: Record<string, unknown>) => ({
    epoch: TEST_EPOCH,
    seq: 1,
    type,
    at: AT,
    data,
  });

  it("drops events of another machine's sessions, projects and providers", () => {
    const cases: Array<[string, Record<string, unknown>, boolean]> = [
      [EventTypes.sessionUpdated, { session: { sessionId: "pc:a", provider: "pc" } }, false],
      [EventTypes.sessionUpdated, { session: { sessionId: "a", provider: "claude" } }, true],
      [EventTypes.sessionRemoved, { sessionId: "pc:a", projectId: "p" }, false],
      [EventTypes.projectUpdated, { project: { projectId: "prj_far" } }, false],
      [EventTypes.projectRemoved, { projectId: "prj_far" }, false],
      [EventTypes.attentionOpened, { attention: { sessionId: "pc:a", projectId: "p" } }, false],
      [EventTypes.subagentUpdated, { subagent: { sessionId: "pc:a" } }, false],
      [EventTypes.sessionCommandsChanged, { sessionId: "pc:a" }, false],
      [EventTypes.providerUpdated, { provider: { id: "pc" } }, false],
      [EventTypes.providerUsage, { provider: "pc", usage: null }, false],
      [EventTypes.providerUsage, { provider: "claude", usage: null }, true],
      [EventTypes.pairRequestsChanged, { items: [] }, false],
      ["something.new", {}, false],
    ];
    for (const [type, data, shown] of cases) {
      expect([type, data, eventForCore(FOREIGN, event(type, data))]).toEqual([type, data, shown]);
    }
  });

  it("knows a machine's provider by its mark, also after it is gone", () => {
    let providers: Array<{ id: string; machine?: unknown }> = [{ id: "claude" }];
    const foreign = foreignFrom({
      providers: () => providers,
      providerOfSession: (id) => (id === "known" ? "claude" : null),
    });
    expect([foreign.provider("pc"), foreign.session("pc:x")]).toEqual([false, false]);
    providers = [{ id: "claude" }, { id: "pc", machine: { label: "PC" } }];
    expect([foreign.session("pc:x"), foreign.session("known")]).toEqual([true, false]);
    providers = [{ id: "claude" }];
    expect(foreign.provider("pc")).toBe(true);
  });

  it("keeps a session stored under a machine's project foreign without its link", () => {
    const foreign = foreignFrom({
      providers: () => [{ id: "claude" }],
      providerOfSession: () => null,
      ownedSession: (id) => id === "pc:a",
    });
    expect([foreign.session("pc:a"), foreign.session("b")]).toEqual([true, false]);
  });

  it("knows a machine that came and went while no core device was looking", () => {
    // The set is filled when the machine is started, not when a filter happens to ask.
    const foreign = foreignFrom({
      providers: () => [{ id: "claude" }],
      machineIds: new Set(["pc"]),
      providerOfSession: () => null,
    });
    const left = event(EventTypes.sessionRemoved, { sessionId: "pc:a", projectId: "p" });
    expect(eventForCore(foreign, left)).toBe(false);
    expect(eventForCore(foreign, { ...left, data: { sessionId: "a", projectId: "p" } })).toBe(true);
  });

  it("leaves everything of another machine out of the snapshot", () => {
    const pair = (own: object, far: object) => [own, far];
    const shown = snapshotForCore(FOREIGN, {
      projects: pair({ projectId: "p" }, { projectId: "prj_far" }),
      sessions: pair({ sessionId: "a", provider: "claude" }, { sessionId: "pc:a" }),
      attention: pair({ sessionId: "a", projectId: "p" }, { sessionId: "pc:a" }),
      subagents: pair({ sessionId: "a" }, { sessionId: "pc:a" }),
      providers: pair({ id: "claude" }, { id: "pc" }),
    } as unknown as Snapshot);
    expect(shown).toEqual({
      projects: [{ projectId: "p" }],
      sessions: [{ sessionId: "a", provider: "claude" }],
      attention: [{ sessionId: "a", projectId: "p" }],
      subagents: [{ sessionId: "a" }],
      providers: [{ id: "claude" }],
    });
  });

  it("does not name this hub's own devices to another hub", () => {
    const attention = { sessionId: "a", projectId: "p", deviceName: "Desk Mac" };
    const shown = snapshotForCore(FOREIGN, {
      projects: [],
      sessions: [],
      attention: [attention],
      subagents: [],
    } as unknown as Snapshot);
    expect(shown.attention).toEqual([{ ...attention, deviceName: null }]);
    expect(eventAsCore(event(EventTypes.attentionResolved, { attention })).data).toEqual({
      attention: { ...attention, deviceName: null },
    });
  });

  it("filters the live and the replayed events without renumbering, and refuses reads by id", async () => {
    api = await createTestApi({ listen: true, foreign: FOREIGN });
    const core = await coreDevice(api, true);
    const publish = () => {
      api.bus.publish(EventTypes.sessionCommandsChanged, { sessionId: "pc:a", fetchedAt: AT });
      api.bus.publish(EventTypes.sessionCommandsChanged, { sessionId: "b", fetchedAt: AT });
    };
    const from = api.bus.seq;
    publish();
    const { socket, ready } = await authed(api, core.token ?? "", { epoch: TEST_EPOCH, seq: from });
    expect(ready.replayed).toBe(1);
    expect(await socket.next()).toMatchObject({ seq: from + 2, data: { sessionId: "b" } });
    publish();
    expect(await socket.next()).toMatchObject({ seq: from + 4, data: { sessionId: "b" } });
    socket.ws.send(JSON.stringify({ op: "subscribe", sessionId: "pc:a" }));
    expect(await socket.next()).toMatchObject({
      status: "refused",
      reason: "session_not_found",
    });
    socket.ws.close();

    const get = async (url: string) =>
      (await core.http({ method: "GET", url, token: core.token ?? "" })).status;
    expect(await get("/api/v1/sessions/pc:a/conversation")).toBe(404);
    expect(await get("/api/v1/sessions/pc:a/conversation/outline")).toBe(404);
    expect(await get("/api/v1/sessions/pc:a/subagents/x/conversation")).toBe(404);
    expect(await get("/api/v1/projects/prj_far/history")).toBe(404);
    expect(await get("/api/v1/projects/prj_near/models?provider=pc")).toBe(404);
    const sent = await core.command(CommandNames.sessionsInterrupt, {
      commandId: newCommandId(),
      sessionId: "pc:a",
    });
    expect(sent.status).toBe(404);
    const snapshot = await core.http({
      method: "GET",
      url: "/api/v1/snapshot",
      token: core.token ?? "",
    });
    expect(Snapshot.parse(snapshot.body).sessions).toEqual([]);
  });
});

describe("the hub's own address (FB-99), sockets", () => {
  it("closes the sockets of the old address when it is turned off, and only them", async () => {
    const origin = "https://desk.tail-test.ts.net:47843";
    const host = new URL(origin).host;
    const meta: Meta = { ...META, remoteOrigin: origin };
    const off = { origin: null, managed: false };
    const api = await createTestApi({
      listen: true,
      meta: () => meta,
      remote: {
        current: () => ({ origin: meta.remoteOrigin ?? null, managed: true }),
        enable: async () => ({ ok: true, remote: off }),
        disable: async () => {
          meta.remoteOrigin = null;
          return { ok: true, remote: off };
        },
      },
    });
    try {
      const client = await signedIn(api);
      const near = await authed(api, client.token ?? "");
      const far = await authed(api, client.token ?? "", undefined, { "x-forwarded-host": host });
      const sent = await client.command(CommandNames.remoteDisable, { commandId: newCommandId() });
      expect(sent.status).toBe(200);
      expect((await far.socket.closed).code).toBe(1001);
      expect(near.socket.ws.readyState).toBe(WebSocket.OPEN);
      near.socket.ws.close();
    } finally {
      await api.close();
    }
  });
});

describe("the hub's own address (FB-99)", () => {
  let api: TestApi;
  afterEach(() => api?.close());

  const origin = "https://desk.tail-test.ts.net:47843";
  const meta = { ...META };
  const remote = {
    current: () => ({ origin: meta.remoteOrigin ?? null, managed: true }),
    enable: async () => {
      meta.remoteOrigin = origin;
      return { ok: true as const, remote: { origin, managed: true } };
    },
    disable: async () => ({ ok: false as const, problem: { reason: "not_managed", fix: null } }),
  };

  it("is changed from the computer only, and the guard follows without a restart", async () => {
    api = await createTestApi({ remote, meta: () => meta });
    const client = await pairedDevice(api);
    const host = new URL(origin).host;
    const viaTunnel = () => client.http({ method: "GET", url: "/api/meta", headers: { host } });
    expect((await viaTunnel()).status).toBe(421);
    const on = await client.command(CommandNames.remoteEnable, { commandId: newCommandId() });
    expect(on.status).toBe(200);
    expect((await viaTunnel()).body).toMatchObject({ remoteOrigin: origin });
    const far = await client.http({
      method: "POST",
      url: "/api/v1/commands/remote.disable",
      token: client.token ?? "",
      headers: { host },
      body: { commandId: newCommandId() },
    });
    expect([far.status, far.body]).toMatchObject([403, { error: { code: "local_only" } }]);
    const near = await client.command(CommandNames.remoteDisable, { commandId: newCommandId() });
    expect([near.status, near.body]).toMatchObject([
      409,
      { error: { code: "remote_unavailable", details: { reason: "not_managed" } } },
    ]);
  });
});
