import { webcrypto } from "node:crypto";
import {
  AuthChallengeResponse,
  AuthTokenResponse,
  DevicePairedData,
  ErrorEnvelope,
  EventEnvelope,
  type EventEnvelope as EventEnvelopeType,
  PairResponse,
} from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PAIRING_CODE_TTL_MS } from "../../src/api/auth/codes.ts";
import { NONCE_TTL_MS } from "../../src/api/auth/tokens.ts";
import { createTestApi, type TestApi } from "../support/api.ts";
import { DeviceClient, type HttpResult } from "../support/device-client.ts";

function expectError(result: HttpResult, status: number, code: string): void {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  expect(ErrorEnvelope.parse(result.body).error.code).toBe(code);
}

describe("POST /api/v1/pair", () => {
  let api: TestApi;
  let events: EventEnvelopeType[];
  beforeEach(async () => {
    api = await createTestApi({ fakeClock: true });
    events = [];
    api.bus.subscribe((event) => events.push(event));
  });
  afterEach(() => api.close());

  it("pairs with a fresh code (dash optional, any case), burns it and broadcasts device.paired", async () => {
    const code = api.auth.createPairingCode(api.port());
    const client = await DeviceClient.create(api.http);
    const response = await client.pairRaw(code.code.replace("-", "").toLowerCase(), "Mac sidebar");
    expect(response.status).toBe(200);
    const { device } = PairResponse.parse(response.body);
    expect(device).toMatchObject({ name: "Mac sidebar", current: true, lastSeenAt: null });
    expect(device.deviceId).toMatch(/^dev_[0-9A-HJKMNP-TV-Z]{26}$/);

    expect(events).toHaveLength(1);
    const event = EventEnvelope.parse(events[0]);
    expect(event).toMatchObject({ epoch: api.bus.epoch, seq: 1, type: "device.paired" });
    expect(DevicePairedData.parse(event.data).device).toEqual({ ...device, current: false });

    const row = api.db.prepare("SELECT * FROM devices").get() as Record<string, unknown>;
    expect(JSON.parse(String(row.public_key_jwk))).toEqual({
      kty: "EC",
      crv: "P-256",
      x: client.publicKey.x,
      y: client.publicKey.y,
    });
    expect(row.key_thumbprint).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const again = await DeviceClient.create(api.http);
    expectError(await again.pairRaw(code.code), 401, "pairing_code_invalid");
  });

  it("answers pairing_code_expired after 5 minutes and pairing_code_invalid for an unknown code", async () => {
    const code = api.auth.createPairingCode(api.port());
    const client = await DeviceClient.create(api.http);
    expectError(await client.pairRaw("ABCD-EFGH"), 401, "pairing_code_invalid");
    api.clock.now += PAIRING_CODE_TTL_MS;
    expectError(await client.pairRaw(code.code), 401, "pairing_code_expired");
  });

  it("locks outstanding codes after 5 wrong tries (pairing_locked)", async () => {
    const code = api.auth.createPairingCode(api.port());
    const client = await DeviceClient.create(api.http);
    for (let i = 0; i < 5; i += 1) {
      expectError(await client.pairRaw("ZZZZ-ZZZZ"), 401, "pairing_code_invalid");
    }
    expectError(await client.pairRaw(code.code), 429, "pairing_locked");
  });

  it("refuses a bad key with key_invalid before the code, which stays usable", async () => {
    const code = api.auth.createPairingCode(api.port());
    const client = await DeviceClient.create(api.http);
    const p384 = await webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-384" }, true, [
      "sign",
      "verify",
    ]);
    for (const publicKey of [
      await webcrypto.subtle.exportKey("jwk", p384.publicKey),
      { kty: "EC", crv: "P-256", x: "AA", y: "BB" },
      { ...client.publicKey, y: Buffer.alloc(32, 7).toString("base64url") },
    ]) {
      const response = await api.http({
        method: "POST",
        url: "/api/v1/pair",
        body: { code: code.code, name: "x", publicKey },
      });
      expectError(response, 400, "key_invalid");
    }
    expect(api.auth.codes.openCount()).toBe(1);
    await client.pair(code.code);

    // The same key again is key_invalid, and the second code is not consumed.
    const second = api.auth.createPairingCode(api.port());
    expectError(await client.pairRaw(second.code), 400, "key_invalid");
    expect(api.auth.codes.openCount()).toBe(1);
  });

  it("answers bad_request for a malformed body without touching codes", async () => {
    api.auth.createPairingCode(api.port());
    const client = await DeviceClient.create(api.http);
    for (const body of [
      {},
      { code: "ABCD-EFGH", name: "", publicKey: client.publicKey },
      { code: "ABCD-EFGH", name: "x".repeat(65), publicKey: client.publicKey },
      { code: 1, name: "x", publicKey: client.publicKey },
      { code: "ABCD-EFGH", name: "x", publicKey: "key" },
    ]) {
      expectError(
        await api.http({ method: "POST", url: "/api/v1/pair", body }),
        400,
        "bad_request",
      );
    }
    expect(api.auth.codes.openCount()).toBe(1);
  });

  it("limits pair to 10 requests a minute (rate_limited)", async () => {
    const client = await DeviceClient.create(api.http);
    for (let i = 0; i < 10; i += 1) {
      const response = await api.http({ method: "POST", url: "/api/v1/pair", body: {} });
      expect(response.status).toBe(400);
    }
    expectError(await client.pairRaw("ABCD-EFGH"), 429, "rate_limited");
    api.clock.now += 60_000;
    expectError(await client.pairRaw("ABCD-EFGH"), 401, "pairing_code_invalid");
  });
});

describe("POST /api/v1/auth/challenge and /auth/token", () => {
  let api: TestApi;
  let client: DeviceClient;
  beforeEach(async () => {
    api = await createTestApi({ fakeClock: true });
    client = await DeviceClient.create(api.http);
    await client.pair(api.auth.createPairingCode(api.port()).code);
  });
  afterEach(() => api.close());

  it("issues a 60 s nonce and, for a valid signature, a 12 h token with lastSeenAt set", async () => {
    const challenge = await client.challengeRaw();
    expect(challenge.status).toBe(200);
    const { nonce, expiresAt } = AuthChallengeResponse.parse(challenge.body);
    expect(Buffer.from(nonce, "base64url")).toHaveLength(32);
    expect(Date.parse(expiresAt)).toBe(api.clock.now + NONCE_TTL_MS);

    const deviceId = client.deviceId ?? "";
    const response = await client.tokenRaw({
      deviceId,
      nonce,
      signature: await client.sign(deviceId, nonce),
    });
    expect(response.status).toBe(200);
    const token = AuthTokenResponse.parse(response.body);
    expect(Date.parse(token.expiresAt)).toBe(api.clock.now + 12 * 3_600_000);
    expect(token.device).toMatchObject({ deviceId, current: true });
    expect(Date.parse(token.device.lastSeenAt ?? "")).toBe(api.clock.now);
    expect(Buffer.from(token.token, "base64url")).toHaveLength(32);
  });

  it("refuses a reused, expired or other-device nonce with nonce_invalid", async () => {
    const deviceId = client.deviceId ?? "";
    const first = await client.challenge();
    const signature = await client.sign(deviceId, first.nonce);
    expect((await client.tokenRaw({ deviceId, nonce: first.nonce, signature })).status).toBe(200);
    expectError(
      await client.tokenRaw({ deviceId, nonce: first.nonce, signature }),
      401,
      "nonce_invalid",
    );

    const late = await client.challenge();
    api.clock.now += NONCE_TTL_MS;
    expectError(
      await client.tokenRaw({
        deviceId,
        nonce: late.nonce,
        signature: await client.sign(deviceId, late.nonce),
      }),
      401,
      "nonce_invalid",
    );

    const other = await DeviceClient.create(api.http);
    await other.pair(api.auth.createPairingCode(api.port()).code);
    const foreign = await other.challenge();
    expectError(
      await client.tokenRaw({
        deviceId,
        nonce: foreign.nonce,
        signature: await client.sign(deviceId, foreign.nonce),
      }),
      401,
      "nonce_invalid",
    );
    expectError(
      await client.tokenRaw({ deviceId, nonce: "made-up", signature }),
      401,
      "nonce_invalid",
    );
  });

  it("refuses a wrong or malformed signature with signature_invalid, consuming the nonce", async () => {
    const deviceId = client.deviceId ?? "";
    const stranger = await DeviceClient.create(api.http);
    for (const make of [
      (nonce: string) => stranger.sign(deviceId, nonce),
      (nonce: string) => client.sign(deviceId, `${nonce}x`),
      async () => Buffer.alloc(63).toString("base64url"),
      async () => "not base64url!",
    ]) {
      const { nonce } = await client.challenge();
      expectError(
        await client.tokenRaw({ deviceId, nonce, signature: await make(nonce) }),
        401,
        "signature_invalid",
      );
      expectError(
        await client.tokenRaw({ deviceId, nonce, signature: await client.sign(deviceId, nonce) }),
        401,
        "nonce_invalid",
      );
    }
  });

  it("answers device_unknown for an unknown device and bad_request for a malformed id", async () => {
    const unknown = "dev_01J9Z3K5V7X8Y9Z0A1B2C3D4E5";
    expectError(await client.challengeRaw(unknown), 401, "device_unknown");
    const { nonce } = await client.challenge();
    expectError(
      await client.tokenRaw({
        deviceId: unknown,
        nonce,
        signature: await client.sign(unknown, nonce),
      }),
      401,
      "device_unknown",
    );
    expectError(await client.challengeRaw("dev_nope"), 400, "bad_request");
    expectError(
      await api.http({ method: "POST", url: "/api/v1/auth/token", body: { deviceId: unknown } }),
      400,
      "bad_request",
    );
  });

  it("limits auth/* to 30 requests a minute (rate_limited)", async () => {
    for (let i = 0; i < 30; i += 1) {
      expect((await client.challengeRaw()).status).toBe(200);
    }
    expectError(await client.challengeRaw(), 429, "rate_limited");
    expectError(
      await client.tokenRaw({ deviceId: client.deviceId ?? "", nonce: "n", signature: "s" }),
      429,
      "rate_limited",
    );
    api.clock.now += 2_000; // one token back (60 s / 30)
    expect((await client.challengeRaw()).status).toBe(200);
  });

  it("never logs the code, nonce or token", async () => {
    const code = api.auth.createPairingCode(api.port());
    const second = await DeviceClient.create(api.http);
    await second.pair(code.code);
    const { nonce } = await second.challenge();
    const deviceId = second.deviceId ?? "";
    const response = await second.tokenRaw({
      deviceId,
      nonce,
      signature: await second.sign(deviceId, nonce),
    });
    const { token } = AuthTokenResponse.parse(response.body);
    const log = api.logLines.join("\n");
    expect(log).toContain("device_signed_in");
    for (const secret of [code.code, code.code.replace("-", ""), nonce, token]) {
      expect(log).not.toContain(secret);
    }
  });
});
