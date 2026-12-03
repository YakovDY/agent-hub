import { DevicesCreatePairingCodeAccepted, ErrorEnvelope, Meta } from "@agent-hub/contract";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildAdmin } from "../../src/api/admin.ts";
import { createTestApi, META, pairedDevice, type TestApi } from "../support/api.ts";
import { DeviceClient, type Http, injectHttp, newCommandId } from "../support/device-client.ts";

const REMOTE = "https://desk.e2e-tailnet.ts.net";
const REMOTE_HOST = "desk.e2e-tailnet.ts.net";

function codeOf(body: unknown): { code: string; url: string } {
  return DevicesCreatePairingCodeAccepted.parse(body).result;
}

/** Variant B transport: a loopback Host plus the proxy's X-Forwarded-Host. */
function viaForwarded(api: TestApi): Http {
  const base = injectHttp(api.app, `127.0.0.1:${api.port()}`);
  return (request) =>
    base({
      ...request,
      headers: { "x-forwarded-host": REMOTE_HOST, origin: REMOTE, ...request.headers },
    });
}

describe("remote pairing (AD-72)", () => {
  let api: TestApi;
  beforeEach(async () => {
    api = await createTestApi({ remoteOrigin: REMOTE });
  });
  afterEach(() => api.close());

  it("serves remoteOrigin in /api/meta", async () => {
    const response = await api.app.inject({
      method: "GET",
      url: "/api/meta",
      headers: { host: api.host },
    });
    expect(Meta.parse(response.json()).remoteOrigin).toBe(REMOTE);
    expect(Meta.parse(response.json())).toEqual({ ...META, remoteOrigin: REMOTE });
  });

  it("makes remote links on the tunnel origin, /m/pair for a phone, and keeps local codes local", async () => {
    const mac = await pairedDevice(api);
    const desktop = codeOf(
      (
        await mac.command("devices.createPairingCode", {
          commandId: newCommandId(),
          target: "remote",
        })
      ).body,
    );
    expect(desktop.url).toBe(`${REMOTE}/pair#code=${desktop.code}`);
    const phone = codeOf(
      (
        await mac.command("devices.createPairingCode", {
          commandId: newCommandId(),
          target: "remote",
          formFactor: "phone",
        })
      ).body,
    );
    expect(phone.url).toBe(`${REMOTE}/m/pair#code=${phone.code}`);
    const local = codeOf(
      (await mac.command("devices.createPairingCode", { commandId: newCommandId() })).body,
    );
    expect(local.url).toBe(`http://localhost:${api.port()}/pair#code=${local.code}`);
  });

  it("replays a createPairingCode with the same id and body (target kept); a changed target is command_id_reused", async () => {
    const mac = await pairedDevice(api);
    const commandId = newCommandId();
    const first = await mac.command("devices.createPairingCode", { commandId, target: "remote" });
    const again = await mac.command("devices.createPairingCode", { commandId, target: "remote" });
    expect(again.body).toEqual(first.body);
    expect(codeOf(again.body).url.startsWith(REMOTE)).toBe(true);
    const changed = await mac.command("devices.createPairingCode", { commandId });
    expect(changed.status).toBe(409);
  });

  it("pairs through the tunnel (variants A and B) as origin remote with the declared form factor", async () => {
    const mac = await pairedDevice(api);
    const create = async (formFactor: "phone" | "desktop") =>
      codeOf(
        (
          await mac.command("devices.createPairingCode", {
            commandId: newCommandId(),
            target: "remote",
            formFactor,
          })
        ).body,
      ).code;

    const a = await DeviceClient.create(injectHttp(api.app, REMOTE_HOST));
    const paired = await a.pairRaw(await create("phone"));
    expect(paired.status).toBe(200);
    // pairRaw sends no formFactor; the phone entry does. Pair a second one with it.
    const b = await DeviceClient.create(viaForwarded(api));
    const bRaw = await b.http({
      method: "POST",
      url: "/api/v1/pair",
      body: {
        code: await create("phone"),
        name: "Pixel",
        publicKey: b.publicKey,
        formFactor: "phone",
      },
    });
    expect(bRaw.status).toBe(200);
    const devices = await mac.listDevices();
    const bySeen = Object.fromEntries(devices.map((d) => [d.name, d]));
    expect(bySeen["Test device"]).toMatchObject({
      origin: "remote",
      formFactor: "desktop",
      kind: "remote",
    });
    expect(bySeen.Pixel).toMatchObject({ origin: "remote", formFactor: "phone", kind: "phone" });
    expect(devices.find((d) => d.current)).toMatchObject({ origin: "local", kind: "desk" });
  });

  it("answers a cross-origin redemption exactly like a wrong code, and counts it toward the lock", async () => {
    const mac = await pairedDevice(api);
    const remoteCode = codeOf(
      (
        await mac.command("devices.createPairingCode", {
          commandId: newCommandId(),
          target: "remote",
        })
      ).body,
    ).code;
    const localCode = codeOf(
      (await mac.command("devices.createPairingCode", { commandId: newCommandId() })).body,
    ).code;

    const onLocalhost = await DeviceClient.create(api.http);
    const viaTunnel = await DeviceClient.create(injectHttp(api.app, REMOTE_HOST));
    const wrong = await onLocalhost.pairRaw("ZZZZ-ZZZZ");
    const remoteOnLocal = await onLocalhost.pairRaw(remoteCode);
    const localOnRemote = await viaTunnel.pairRaw(localCode);
    for (const response of [remoteOnLocal, localOnRemote]) {
      expect(response.status).toBe(wrong.status);
      expect(ErrorEnvelope.parse(response.body)).toEqual(ErrorEnvelope.parse(wrong.body));
      expect(ErrorEnvelope.parse(response.body).error.code).toBe("pairing_code_invalid");
    }
    // The codes were not burned: each still works on its own origin.
    expect((await viaTunnel.pairRaw(remoteCode)).status).toBe(200);
    expect((await onLocalhost.pairRaw(localCode)).status).toBe(200);
  });

  it("locks out after five mismatches, remote codes included", async () => {
    const mac = await pairedDevice(api);
    const remoteCode = codeOf(
      (
        await mac.command("devices.createPairingCode", {
          commandId: newCommandId(),
          target: "remote",
        })
      ).body,
    ).code;
    const client = await DeviceClient.create(api.http);
    for (let i = 0; i < 5; i += 1) {
      expect((await client.pairRaw(remoteCode)).status).toBe(401);
    }
    const viaTunnel = await DeviceClient.create(injectHttp(api.app, REMOTE_HOST));
    const locked = await viaTunnel.pairRaw(remoteCode);
    expect(locked.status).toBe(429);
  });

  it("defaults a device to local desktop (kind desk) when pairing on localhost without a form factor", async () => {
    const client = await pairedDevice(api);
    const [self] = await client.listDevices();
    expect(self).toMatchObject({ origin: "local", formFactor: "desktop", kind: "desk" });
  });
});

describe("remote pairing without remoteOrigin", () => {
  let api: TestApi;
  let admin: FastifyInstance;
  beforeEach(async () => {
    api = await createTestApi();
    admin = buildAdmin({
      meta: () => META,
      log: api.log,
      db: api.db,
      auth: api.auth,
      apiPort: api.port,
      hookPort: () => 48978,
      pid: 1,
      startedAt: "2026-12-01T10:00:00.000Z",
    });
  });
  afterEach(async () => {
    await admin.close();
    await api.close();
  });

  it("rejects the command target remote with remote_origin_unset", async () => {
    const mac = await pairedDevice(api);
    const response = await mac.command("devices.createPairingCode", {
      commandId: newCommandId(),
      target: "remote",
    });
    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({
      status: "rejected",
      error: { code: "remote_origin_unset" },
    });
  });

  it("rejects the admin route with remote_origin_unset and accepts local, empty and typed bodies", async () => {
    const refused = await admin.inject({
      method: "POST",
      url: "/admin/v1/pairing-codes",
      payload: { target: "remote", formFactor: "phone" },
    });
    expect(refused.statusCode).toBe(400);
    expect(ErrorEnvelope.parse(refused.json()).error.code).toBe("remote_origin_unset");
    const local = await admin.inject({
      method: "POST",
      url: "/admin/v1/pairing-codes",
      payload: { target: "local" },
    });
    expect(local.statusCode).toBe(200);
    const bad = await admin.inject({
      method: "POST",
      url: "/admin/v1/pairing-codes",
      payload: { target: "elsewhere" },
    });
    expect(bad.statusCode).toBe(400);
  });

  it("the admin route makes remote links when meta carries remoteOrigin", async () => {
    const withRemote = buildAdmin({
      meta: () => ({ ...META, remoteOrigin: REMOTE }),
      log: api.log,
      db: api.db,
      auth: api.auth,
      apiPort: api.port,
      hookPort: () => 48978,
      pid: 1,
      startedAt: "2026-12-01T10:00:00.000Z",
    });
    const response = await withRemote.inject({
      method: "POST",
      url: "/admin/v1/pairing-codes",
      payload: { target: "remote", formFactor: "phone" },
    });
    await withRemote.close();
    expect(response.statusCode).toBe(200);
    expect((response.json() as { url: string }).url).toMatch(
      new RegExp(`^${REMOTE}/m/pair#code=[0-9A-Z]{4}-[0-9A-Z]{4}$`),
    );
  });
});
