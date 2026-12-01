import {
  CommandRejected,
  DevicesCreatePairingCodeAccepted,
  DevicesList,
  DevicesRevokeAccepted,
  ErrorEnvelope,
  type EventEnvelope,
} from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PAIRING_CODE_TTL_MS } from "../../src/api/auth/codes.ts";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";
import { DeviceClient, type HttpResult, newCommandId } from "../support/device-client.ts";

function expectError(result: HttpResult, status: number, code: string): void {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  expect(ErrorEnvelope.parse(result.body).error.code).toBe(code);
}

function expectRejected(result: HttpResult, status: number, code: string, commandId: string) {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  expect(CommandRejected.parse(result.body)).toEqual({
    commandId,
    status: "rejected",
    error: { code, message: expect.any(String) },
  });
}

function dumpDb(api: TestApi): string {
  const tables = api.db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all() as Array<{ name: string }>;
  return JSON.stringify(tables.map(({ name }) => api.db.prepare(`SELECT * FROM "${name}"`).all()));
}

describe("token routes", () => {
  let api: TestApi;
  beforeEach(async () => {
    api = await createTestApi({ fakeClock: true, tokenTtlMs: 60_000 });
  });
  afterEach(() => api.close());

  it("refuses no header, a non-bearer header and a forged token with unauthenticated", async () => {
    for (const headers of [
      {},
      { authorization: "Basic abc" },
      { authorization: "Bearer" },
      { authorization: "Bearer forged" },
    ]) {
      expectError(
        await api.http({ method: "GET", url: "/api/v1/devices", headers }),
        401,
        "unauthenticated",
      );
      expectError(
        await api.http({
          method: "POST",
          url: "/api/v1/commands/devices.revoke",
          headers,
          body: { commandId: newCommandId(), deviceId: "dev_x" },
        }),
        401,
        "unauthenticated",
      );
    }
  });

  it("checks the token before parsing the body", async () => {
    const response = await api.app.inject({
      method: "POST",
      url: "/api/v1/commands/devices.revoke",
      headers: { host: api.host, "content-type": "application/json" },
      payload: "{not json",
    });
    expectError(
      { status: response.statusCode, body: response.json(), headers: {} },
      401,
      "unauthenticated",
    );
  });

  it("answers token_expired for a known token past its end", async () => {
    const client = await pairedDevice(api);
    expect((await client.listDevicesRaw()).status).toBe(200);
    api.clock.now += 60_000;
    expectError(await client.listDevicesRaw(), 401, "token_expired");
  });
});

describe("GET /api/v1/devices", () => {
  let api: TestApi;
  beforeEach(async () => {
    api = await createTestApi();
  });
  afterEach(() => api.close());

  it("lists every paired device with the caller marked current", async () => {
    const mac = await pairedDevice(api, "Mac sidebar");
    const phone = await pairedDevice(api, "Phone");
    const response = await mac.listDevicesRaw();
    expect(response.status).toBe(200);
    const { items } = DevicesList.parse(response.body);
    expect(items.map((d) => [d.name, d.current])).toEqual([
      ["Mac sidebar", true],
      ["Phone", false],
    ]);
    const fromPhone = await phone.listDevices();
    expect(fromPhone.find((d) => d.current)?.deviceId).toBe(phone.deviceId);
    expect(items.every((d) => d.lastSeenAt !== null)).toBe(true);
  });
});

describe("devices.revoke", () => {
  let api: TestApi;
  let events: EventEnvelope[];
  beforeEach(async () => {
    api = await createTestApi();
    events = [];
    api.bus.subscribe((event) => events.push(event));
  });
  afterEach(() => api.close());

  it("deletes the row and every token at once and broadcasts device.revoked", async () => {
    const mac = await pairedDevice(api, "Mac");
    const phone = await pairedDevice(api, "Phone");
    const phoneToken = phone.token;
    const commandId = newCommandId();
    const response = await mac.command("devices.revoke", { commandId, deviceId: phone.deviceId });
    expect(response.status).toBe(200);
    expect(DevicesRevokeAccepted.parse(response.body)).toEqual({
      commandId,
      status: "accepted",
      result: {},
    });
    expect(events.at(-1)).toMatchObject({
      type: "device.revoked",
      data: { deviceId: phone.deviceId },
    });
    expectError(await phone.listDevicesRaw(phoneToken ?? ""), 401, "unauthenticated");
    expectError(await phone.challengeRaw(), 401, "device_unknown");
    expect((await mac.listDevices()).map((d) => d.name)).toEqual(["Mac"]);
  });

  it("lets a device revoke itself", async () => {
    const mac = await pairedDevice(api);
    const response = await mac.command("devices.revoke", {
      commandId: newCommandId(),
      deviceId: mac.deviceId,
    });
    expect(response.status).toBe(200);
    expectError(await mac.listDevicesRaw(), 401, "unauthenticated");
  });

  it("rejects an unknown device with 404 device_not_found (stored and replayed)", async () => {
    const mac = await pairedDevice(api);
    const commandId = newCommandId();
    const body = { commandId, deviceId: "dev_01J9Z3K5V7X8Y9Z0A1B2C3D4E5" };
    expectRejected(await mac.command("devices.revoke", body), 404, "device_not_found", commandId);
    expectRejected(await mac.command("devices.revoke", body), 404, "device_not_found", commandId);
  });

  it("is idempotent: same id and body replays, another body is command_id_reused", async () => {
    const mac = await pairedDevice(api, "Mac");
    const phone = await pairedDevice(api, "Phone");
    const tablet = await pairedDevice(api, "Tablet");
    const commandId = newCommandId();
    const body = { commandId, deviceId: phone.deviceId };
    const first = await mac.command("devices.revoke", body);
    const eventsAfterFirst = events.length;
    const second = await mac.command("devices.revoke", body);
    expect(second.status).toBe(first.status);
    expect(second.body).toEqual(first.body);
    expect(events.length).toBe(eventsAfterFirst); // no second effect

    expectRejected(
      await mac.command("devices.revoke", { commandId, deviceId: tablet.deviceId }),
      409,
      "command_id_reused",
      commandId,
    );
    expectRejected(
      await mac.command("devices.createPairingCode", { commandId }),
      409,
      "command_id_reused",
      commandId,
    );
    expect((await mac.listDevices()).map((d) => d.name)).toEqual(["Mac", "Tablet"]);
    const rows = api.db.prepare("SELECT command_id, name, http_status FROM commands").all();
    expect(rows).toEqual([{ command_id: commandId, name: "devices.revoke", http_status: 200 }]);
  });

  it("answers a schema failure with a 400 envelope and stores nothing", async () => {
    const mac = await pairedDevice(api);
    for (const body of [
      {},
      { commandId: "cmd_x", deviceId: "dev_y" },
      { commandId: newCommandId() },
    ]) {
      expectError(await mac.command("devices.revoke", body), 400, "bad_request");
    }
    expect(api.db.prepare("SELECT count(*) AS n FROM commands").get()).toEqual({ n: 0 });
  });
});

describe("devices.createPairingCode", () => {
  let api: TestApi;
  beforeEach(async () => {
    api = await createTestApi({ fakeClock: true });
  });
  afterEach(() => api.close());

  it("returns a code from memory, repeats it for the same id within 5 min, never writes it", async () => {
    const mac = await pairedDevice(api);
    const commandId = newCommandId();
    const first = await mac.command("devices.createPairingCode", { commandId });
    expect(first.status).toBe(200);
    const accepted = DevicesCreatePairingCodeAccepted.parse(first.body);
    expect(accepted.result.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
    expect(accepted.result.url).toBe(
      `http://localhost:${api.port()}/pair#code=${accepted.result.code}`,
    );
    expect(Date.parse(accepted.result.expiresAt)).toBe(api.clock.now + PAIRING_CODE_TTL_MS);

    const repeat = await mac.command("devices.createPairingCode", { commandId });
    expect(repeat.body).toEqual(first.body);

    expectRejected(
      await mac.command("devices.revoke", { commandId, deviceId: mac.deviceId }),
      409,
      "command_id_reused",
      commandId,
    );

    const dump = dumpDb(api);
    expect(dump).not.toContain(accepted.result.code);
    expect(dump).not.toContain(accepted.result.code.replace("-", ""));
    expect(api.db.prepare("SELECT count(*) AS n FROM commands").get()).toEqual({ n: 0 });

    // The code pairs a new device.
    const phone = await DeviceClient.create(api.http);
    await phone.pair(accepted.result.code);

    api.clock.now += PAIRING_CODE_TTL_MS;
    const later = await mac.command("devices.createPairingCode", { commandId });
    expect(later.status).toBe(200);
    expect(DevicesCreatePairingCodeAccepted.parse(later.body).result.code).not.toBe(
      accepted.result.code,
    );
  });
});
