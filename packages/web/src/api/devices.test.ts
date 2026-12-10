import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createPairingCode,
  listDevices,
  pairDevice,
  requestChallenge,
  requestToken,
  revokeDevice,
} from "./devices.ts";

const DEVICE = {
  deviceId: "dev_01J9Z3K5V7X8Y9Z0A1B2C3D4E5",
  name: "Mac sidebar",
  createdAt: "2026-12-01T10:00:00.000Z",
  lastSeenAt: null,
  current: true,
};

function stubFetch(status: number, body: unknown) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify(body), { status });
    }),
  );
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe("device API", () => {
  it("pair posts the code, name and public key and returns the Device", async () => {
    const calls = stubFetch(200, { device: DEVICE });
    const publicKey = { kty: "EC" as const, crv: "P-256" as const, x: "x", y: "y" };
    expect(await pairDevice({ code: "K7QM-2XRT", name: "Mac sidebar", publicKey })).toEqual(DEVICE);
    expect(calls[0]?.url).toBe("/api/v1/pair");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      code: "K7QM-2XRT",
      name: "Mac sidebar",
      publicKey,
    });
  });

  it("pair surfaces the closed-list codes", async () => {
    stubFetch(401, { error: { code: "pairing_code_expired", message: "Expired." } });
    await expect(
      pairDevice({ code: "x", name: "y", publicKey: { kty: "EC", crv: "P-256", x: "", y: "" } }),
    ).rejects.toMatchObject({ status: 401, code: "pairing_code_expired" });
  });

  it("challenge and token parse their answers", async () => {
    stubFetch(200, { nonce: "n", expiresAt: "2026-12-01T10:01:00.000Z" });
    expect(await requestChallenge(DEVICE.deviceId)).toEqual({
      nonce: "n",
      expiresAt: "2026-12-01T10:01:00.000Z",
    });
    stubFetch(200, { token: "t", expiresAt: "2026-12-01T22:00:00.000Z", device: DEVICE });
    expect(
      (await requestToken({ deviceId: DEVICE.deviceId, nonce: "n", signature: "s" })).device,
    ).toEqual(DEVICE);
    stubFetch(200, { token: "t", expiresAt: "not a time", device: DEVICE });
    await expect(
      requestToken({ deviceId: DEVICE.deviceId, nonce: "n", signature: "s" }),
    ).rejects.toThrow();
  });

  it("lists devices with the token", async () => {
    const calls = stubFetch(200, { items: [DEVICE, { ...DEVICE, current: false, name: "Phone" }] });
    const items = await listDevices("tok");
    expect(items.map((d) => d.current)).toEqual([true, false]);
    expect((calls[0]?.init.headers as Record<string, string> | undefined)?.authorization).toBe(
      "Bearer tok",
    );
  });

  it("createPairingCode returns the PairingCode result", async () => {
    const result = {
      code: "K7QM-2XRT",
      expiresAt: "2026-12-01T10:05:00.000Z",
      url: "http://localhost:47800/pair#code=K7QM-2XRT",
    };
    const calls = stubFetch(200, { commandId: "cmd_x", status: "accepted", result });
    expect(await createPairingCode("tok")).toEqual(result);
    expect(calls[0]?.url).toBe("/api/v1/commands/devices.createPairingCode");
  });

  it("createPairingCode sends the remote target and form factor only when given", async () => {
    const result = {
      code: "K7QM-2XRT",
      expiresAt: "2026-12-01T10:05:00.000Z",
      url: "https://desk.ts.net/m/pair#code=K7QM-2XRT",
    };
    const calls = stubFetch(200, { commandId: "cmd_x", status: "accepted", result });
    await createPairingCode("tok", { target: "remote", formFactor: "phone" });
    const body = JSON.parse(String(calls[0]?.init.body)) as Record<string, unknown>;
    expect(body).toMatchObject({ target: "remote", formFactor: "phone" });
    await createPairingCode("tok");
    const plain = JSON.parse(String(calls[1]?.init.body)) as Record<string, unknown>;
    expect(plain).not.toHaveProperty("target");
  });

  it("revokeDevice accepts {} and throws device_not_found", async () => {
    stubFetch(200, { commandId: "cmd_x", status: "accepted", result: {} });
    await expect(revokeDevice("tok", DEVICE.deviceId)).resolves.toBeUndefined();
    stubFetch(404, {
      commandId: "cmd_x",
      status: "rejected",
      error: { code: "device_not_found", message: "Unknown device." },
    });
    await expect(revokeDevice("tok", DEVICE.deviceId)).rejects.toMatchObject({
      code: "device_not_found",
    });
  });
});
