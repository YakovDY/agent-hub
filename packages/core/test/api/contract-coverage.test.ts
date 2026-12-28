/**
 * FB-106: one successful answer of each route and command that no other API test gets (they run
 * against the domain directly there, or only refuse over HTTP), so that the description of its
 * answer is compared with a real one. The services behind them are typed stubs.
 */
import { type Machine, type MachinePairing, ProjectsRegisterAccepted } from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MachinesPort } from "../../src/api/machines-routes.ts";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";
import { type DeviceClient, newCommandId } from "../support/device-client.ts";
import { createSandbox, type Sandbox } from "../support/sandbox.ts";

const TIME = "2026-12-01T10:00:00.000Z";

const MACHINE: Machine = {
  id: "desk",
  label: "Desk",
  origin: "https://desk.example.ts.net",
  addedAt: TIME,
  link: "online",
  since: TIME,
  lastSeenAt: TIME,
  version: "1.0.0",
  os: "linux",
};

const PAIRING: MachinePairing = {
  pairingId: "mp_01J9Z3K5V7X8Y9Z0A1B2C3D4E5",
  origin: "https://desk.example.ts.net",
  label: "Desk",
  code: "123456",
  state: "pending",
  reason: null,
  expiresAt: TIME,
};

const machines: MachinesPort = {
  list: () => ({
    items: [{ ...MACHINE, via: [], gateway: true }],
    pairings: [PAIRING],
    reachable: [
      { coreId: "core_01ARZ3NDEKTSV4RRFFQ69G5FAV", label: "far", via: MACHINE.id, link: "online" },
    ],
  }),
  discover: async () => ({
    hubs: [
      {
        origin: MACHINE.origin,
        name: "desk",
        os: "linux",
        version: "1.0.0",
        state: "ready",
        known: true,
      },
    ],
    silent: [{ name: "phone", os: "iOS" }],
    problem: null,
  }),
  pair: async () => ({ pairing: PAIRING, machine: null }),
  cancelPairing: () => {},
  rename: (_id, label) => ({ ...MACHINE, label }),
  reconnect: async () => MACHINE,
  remove: async () => ({ revoked: true }),
  refreshSoon: () => {},
};

describe("answers the description is checked against", () => {
  let api: TestApi;
  let client: DeviceClient;
  let sandbox: Sandbox;

  beforeEach(async () => {
    sandbox = createSandbox("contract-coverage");
    api = await createTestApi({
      homeDir: sandbox.dir("home"),
      machines,
      remote: {
        current: () => ({ origin: MACHINE.origin, managed: true }),
        enable: async () => ({ ok: true, remote: { origin: MACHINE.origin, managed: true } }),
        disable: async () => ({ ok: true, remote: { origin: null, managed: false } }),
      },
      launch: {
        candidates: async () => ({
          providers: [{ provider: "claude", available: true, markersMatch: true, options: [] }],
        }),
      },
      updates: {
        enabled: true,
        status: () => STATUS,
        check: async () => STATUS,
        install: async () => ({ ok: true, status: STATUS }),
        rollback: async () => ({ ok: true, status: STATUS }),
      },
    });
    client = await pairedDevice(api);
  });
  afterEach(async () => {
    await api.close();
    sandbox.remove();
  });

  const get = async (url: string) =>
    (await client.http({ method: "GET", url, token: client.token })).status;
  const send = async (name: string, body: Record<string, unknown> = {}) =>
    (await client.command(name, { commandId: newCommandId(), ...body })).status;

  it("other computers", async () => {
    expect(await get("/api/v1/machines")).toBe(200);
    expect(await get("/api/v1/machines/discover")).toBe(200);
    expect(await send("machines.pair", { origin: MACHINE.origin })).toBe(200);
    expect(await send("machines.cancelPairing", { pairingId: PAIRING.pairingId })).toBe(200);
    expect(await send("machines.rename", { id: MACHINE.id, label: "Office" })).toBe(200);
    expect(await send("machines.reconnect", { id: MACHINE.id })).toBe(200);
    expect(await send("machines.remove", { id: MACHINE.id })).toBe(200);
  });

  it("the hub's address, launch choices and going back a version", async () => {
    expect(await get("/api/v1/remote")).toBe(200);
    sandbox.dir("home/shop");
    const registered = await client.command("projects.register", {
      commandId: newCommandId(),
      path: "~/shop",
    });
    const { projectId } = ProjectsRegisterAccepted.parse(registered.body).result.project;
    expect(await get(`/api/v1/projects/${projectId}/launch`)).toBe(200);
    expect(await send("updates.rollback", { version: "0.9.0" })).toBe(200);
  });
});

const STATUS = {
  state: "current",
  version: "1.0.0",
  checkedAt: null,
  offer: null,
  reason: null,
  failedVersion: null,
  previous: null,
} as const;
