import type { AuthTokenResponse, Device } from "@agent-hub/contract";
import { describe, expect, it, vi } from "vitest";
import { ApiError, NetworkError } from "../api/client.ts";
import type { DeviceRecord, DeviceStore } from "./device-store.ts";
import { Session, type SessionDeps } from "./session.ts";

const DEVICE: Device = {
  deviceId: "dev_01J9Z3K5V7X8Y9Z0A1B2C3D4E5",
  name: "Mac sidebar",
  createdAt: "2026-12-01T10:00:00.000Z",
  lastSeenAt: null,
  current: true,
};

function memoryStore(): DeviceStore & { record: DeviceRecord | null } {
  return {
    record: null,
    async load() {
      return this.record;
    },
    async save(record) {
      this.record = record;
    },
    async clear() {
      this.record = null;
    },
  };
}

function setup() {
  const store = memoryStore();
  let tokenCount = 0;
  const signed: string[] = [];
  const api = {
    pairDevice: vi.fn(async () => DEVICE),
    requestChallenge: vi.fn(async () => ({
      nonce: `n${tokenCount}`,
      expiresAt: "2026-12-01T10:01:00.000Z",
    })),
    requestToken: vi.fn(async (body: { signature: string }): Promise<AuthTokenResponse> => {
      signed.push(body.signature);
      tokenCount += 1;
      return {
        token: `t${tokenCount}`,
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        device: DEVICE,
      };
    }),
  };
  const deps: SessionDeps = {
    store,
    api: api as unknown as SessionDeps["api"],
    subtle: globalThis.crypto.subtle,
    now: Date.now,
  };
  return { session: new Session(deps), store, api, signed };
}

describe("session", () => {
  it("is unpaired without a stored record", async () => {
    const { session } = setup();
    await session.start();
    expect(session.getState()).toEqual({ status: "unpaired" });
  });

  it("pairs with a non-extractable key, stores the record and signs in", async () => {
    const { session, store, api, signed } = setup();
    await session.pair("K7QM-2XRT", "Mac sidebar");
    expect(api.pairDevice).toHaveBeenCalledWith({
      code: "K7QM-2XRT",
      name: "Mac sidebar",
      publicKey: expect.objectContaining({ kty: "EC", crv: "P-256" }),
    });
    expect(store.record?.deviceId).toBe(DEVICE.deviceId);
    expect(store.record?.keyPair.privateKey.extractable).toBe(false);
    expect(session.getState()).toEqual({ status: "ready", device: DEVICE });
    expect(Buffer.from(signed[0] ?? "", "base64url")).toHaveLength(64);
    expect(await session.getToken()).toBe("t1");
  });

  it("signs in again once on unauthenticated or token_expired, then retries the call", async () => {
    const { session } = setup();
    await session.pair("c", "n");
    for (const code of ["unauthenticated", "token_expired"]) {
      const seen: string[] = [];
      const result = await session.authed(async (token) => {
        seen.push(token);
        if (seen.length === 1) throw new ApiError(401, code, "");
        return "ok";
      });
      expect(result).toBe("ok");
      expect(seen[1]).not.toBe(seen[0]);
    }
  });

  it("forgets the device on device_unknown and shows the pairing screen state", async () => {
    const { session, store, api } = setup();
    await session.pair("c", "n");
    api.requestChallenge.mockRejectedValueOnce(new ApiError(401, "device_unknown", ""));
    session.invalidateToken();
    await expect(session.getToken()).rejects.toMatchObject({ code: "device_unknown" });
    expect(store.record).toBeNull();
    expect(session.getState()).toEqual({ status: "unpaired" });
  });

  it("after a core restart signs in again without pairing (the record stays)", async () => {
    const { session, store, api } = setup();
    await session.pair("c", "n");
    const record = store.record;
    await session.authed(async (token) => {
      if (token === "t1") throw new ApiError(401, "unauthenticated", "");
      return null;
    });
    expect(api.pairDevice).toHaveBeenCalledTimes(1);
    expect(store.record).toBe(record);
  });

  it("ends in a retryable failed state on rate_limited, and Retry (start) signs in", async () => {
    const { session, store, api } = setup();
    await session.pair("c", "n");
    const restarted = new Session({
      store,
      api: api as unknown as SessionDeps["api"],
      subtle: globalThis.crypto.subtle,
      now: Date.now,
    });
    api.requestChallenge.mockRejectedValueOnce(new ApiError(429, "rate_limited", ""));
    await expect(restarted.start()).resolves.toBeUndefined();
    expect(restarted.getState()).toEqual({
      status: "failed",
      deviceName: DEVICE.name,
      code: "rate_limited",
    });
    expect(store.record).not.toBeNull();
    await restarted.start();
    expect(restarted.getState()).toEqual({ status: "ready", device: DEVICE });
  });

  it("start never rejects when the key store fails", async () => {
    const { session, store } = setup();
    store.load = async () => {
      throw new Error("IndexedDB unavailable");
    };
    await expect(session.start()).resolves.toBeUndefined();
    expect(session.getState()).toEqual({
      status: "failed",
      deviceName: null,
      code: "store_unavailable",
    });
  });

  it("is offline (not unpaired) when the core cannot be reached", async () => {
    const { session, store, api } = setup();
    await session.pair("c", "n");
    const second = new Session({
      store,
      api: {
        ...api,
        requestChallenge: vi.fn(async () => Promise.reject(new NetworkError("down"))),
      } as unknown as SessionDeps["api"],
      subtle: globalThis.crypto.subtle,
      now: Date.now,
    });
    await second.start();
    expect(second.getState()).toEqual({ status: "offline", deviceName: DEVICE.name });
    expect(store.record).not.toBeNull();
  });
});
