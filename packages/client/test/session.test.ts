/**
 * Sign-in with a record the old code wrote: the same device, the same key, nothing lost. The
 * behaviour of the session itself is covered by the web client's tests of its subclass.
 */
import { createPublicKey, createVerify } from "node:crypto";
import { authChallengeMessage, type Device } from "@agent-hub/contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, NetworkError } from "../src/client.ts";
import { type DeviceRecord, indexedDbStore, memoryStore } from "../src/device-store.ts";
import { DeviceSession, TOKEN_REFRESH_MS, TOKEN_REFRESH_RETRY_MS } from "../src/session.ts";
import { fakeIndexedDb } from "./support/fake-indexeddb.ts";
import { indexedDbDeviceStore as oldStore } from "./support/old-device-store.ts";

const DEVICE: Device = {
  deviceId: "dev_01J9Z3K5V7X8Y9Z0A1B2C3D4E5",
  name: "Mac sidebar",
  createdAt: "2026-12-01T10:00:00.000Z",
  lastSeenAt: null,
  current: true,
};

/** A core that accepts a signature only when the paired public key verifies it. */
function core(publicKey: () => CryptoKey) {
  return {
    pairDevice: async () => DEVICE,
    requestChallenge: async () => ({ nonce: "n1", expiresAt: "2026-12-01T10:01:00.000Z" }),
    requestToken: async (body: { deviceId: string; nonce: string; signature: string }) => {
      const jwk = await crypto.subtle.exportKey("jwk", publicKey());
      const verify = createVerify("sha256").update(authChallengeMessage(body.deviceId, body.nonce));
      const key = createPublicKey({ key: jwk, format: "jwk" });
      if (!verify.verify({ key, dsaEncoding: "ieee-p1363" }, body.signature, "base64url")) {
        throw new Error("bad signature");
      }
      return {
        token: "t1",
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        device: DEVICE,
      };
    },
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("DeviceSession", () => {
  it("signs in with a record written by the old code and leaves it as it was", async () => {
    vi.stubGlobal("indexedDB", fakeIndexedDb().factory);
    const keyPair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
      "sign",
      "verify",
    ]);
    const record = {
      deviceId: DEVICE.deviceId,
      keyPair,
      name: DEVICE.name,
      pairedAt: DEVICE.createdAt,
      notify: true,
      alerts: "desktop" as const,
    };
    await oldStore.save(record);
    const session = new DeviceSession({
      store: indexedDbStore(),
      api: core(() => keyPair.publicKey),
      subtle: crypto.subtle,
      now: Date.now,
    });
    await session.start();
    expect(session.getState()).toEqual({ status: "ready", device: DEVICE });
    expect(await oldStore.load()).toBe(record);
    session.stop();
  });

  it("is unpaired without a record, then pairs", async () => {
    const store = memoryStore<DeviceRecord>();
    let publicKey: CryptoKey | null = null;
    const subtle = crypto.subtle;
    const session = new DeviceSession({
      store,
      api: core(() => publicKey as CryptoKey),
      subtle,
      now: Date.now,
    });
    await session.start();
    expect(session.getState()).toEqual({ status: "unpaired" });
    const save = store.save.bind(store);
    store.save = async (record) => {
      publicKey = record.keyPair.publicKey;
      await save(record);
    };
    await session.pair("K7QM-2XRT", DEVICE.name);
    expect(session.getState().status).toBe("ready");
    expect((await store.load())?.keyPair.privateKey.extractable).toBe(false);
    session.stop();
  });
});

const OTHER = "dev_01J9Z3K5V7X8Y9Z0A1B2C3D4E6";
const revoked = () => new ApiError(401, "device_unknown", "");

/** A core that knows the devices in `known`; tokens are `<deviceId>/<n>` and last 12 h. */
async function scripted() {
  const keyPair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
    "sign",
    "verify",
  ]);
  const record = (deviceId: string): DeviceRecord => ({
    deviceId,
    keyPair,
    name: "x",
    pairedAt: DEVICE.createdAt,
  });
  const known = new Set([DEVICE.deviceId]);
  const store = memoryStore(record(DEVICE.deviceId));
  let issued = 0;
  const api = {
    pairDevice: vi.fn(async () => {
      known.add(OTHER);
      return { ...DEVICE, deviceId: OTHER };
    }),
    requestChallenge: vi.fn(async (deviceId: string) => {
      if (!known.has(deviceId)) throw revoked();
      return { nonce: "n1", expiresAt: DEVICE.createdAt };
    }),
    requestToken: vi.fn(async ({ deviceId }: { deviceId: string }) => {
      issued += 1;
      return {
        token: `${deviceId}/${issued}`,
        expiresAt: new Date(Date.now() + 12 * 3_600_000).toISOString(),
        device: { ...DEVICE, deviceId },
      };
    }),
  };
  const session = new DeviceSession({ store, api, subtle: crypto.subtle, now: Date.now });
  return { session, store, api, known, record };
}

describe("a pairing is not lost", () => {
  it("a window with a revoked device takes the record another window paired since", async () => {
    const t = await scripted();
    await t.session.start();
    t.known.clear();
    t.known.add(OTHER);
    await t.store.save(t.record(OTHER));
    t.session.invalidateToken();
    expect(await t.session.getToken()).toMatch(OTHER);
    expect((await t.store.load())?.deviceId).toBe(OTHER);
    expect(t.session.getState()).toMatchObject({ status: "ready", device: { deviceId: OTHER } });
    t.session.stop();
  });

  it("forget keeps another window's new record too, and says so", async () => {
    const t = await scripted();
    await t.session.start();
    t.known.add(OTHER);
    await t.store.save(t.record(OTHER));
    expect(await t.session.forget()).toBe(true);
    expect((await t.store.load())?.deviceId).toBe(OTHER);
    // Refused itself now: a clean end.
    expect(await t.session.forget()).toBe(false);
    expect(await t.store.load()).toBeNull();
    expect(t.session.getState()).toEqual({ status: "unpaired" });
  });

  it("pairing while the old, revoked device still signs in ends with the new device", async () => {
    const t = await scripted();
    t.known.clear();
    let refuse = () => {};
    t.api.requestChallenge.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          refuse = () => reject(revoked());
        }),
    );
    const started = t.session.start();
    const paired = t.session.pair("K7QM-2XRT", "x");
    await vi.waitFor(async () => expect((await t.store.load())?.deviceId).toBe(OTHER));
    refuse();
    await Promise.all([started, paired]);
    expect((await t.store.load())?.deviceId).toBe(OTHER);
    expect(t.session.getState()).toMatchObject({ status: "ready", device: { deviceId: OTHER } });
    expect(await t.session.getToken()).toMatch(OTHER);
    t.session.stop();
  });
});

describe("the token's renewal", () => {
  afterEach(() => vi.useRealTimers());

  it("that fails after 11 h changes nothing yet and is tried again", async () => {
    vi.useFakeTimers({ now: Date.parse(DEVICE.createdAt) });
    const t = await scripted();
    await t.session.start();
    const first = await t.session.getToken();
    t.api.requestChallenge.mockRejectedValueOnce(new NetworkError("just woke up"));
    await vi.advanceTimersByTimeAsync(TOKEN_REFRESH_MS);
    expect(t.session.getState().status).toBe("ready");
    expect(await t.session.getToken()).toBe(first);
    t.session.stop();
  });

  it("comes a minute after the failed one, and stops with the session", async () => {
    vi.useFakeTimers({ now: Date.parse(DEVICE.createdAt) });
    const t = await scripted();
    await t.session.start();
    const calls = () => t.api.requestChallenge.mock.calls.length;
    t.api.requestChallenge.mockRejectedValue(new NetworkError("down"));
    await vi.advanceTimersByTimeAsync(TOKEN_REFRESH_MS);
    expect(calls()).toBe(2);
    await vi.advanceTimersByTimeAsync(TOKEN_REFRESH_RETRY_MS);
    expect(calls()).toBe(3);
    t.session.stop();
    await vi.advanceTimersByTimeAsync(TOKEN_REFRESH_MS);
    expect(calls()).toBe(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is one sign-in for calls whose 401 come one after another", async () => {
    const t = await scripted();
    await t.session.start();
    const old = await t.session.getToken();
    const expired = () => new ApiError(401, "unauthenticated", "");
    let late = () => {};
    const slow = t.session.authed((token) =>
      token === old
        ? new Promise<string>((_, reject) => {
            late = () => reject(expired());
          })
        : Promise.resolve(token),
    );
    const quick = t.session.authed(async (token) => {
      if (token === old) throw expired();
      return token;
    });
    const renewed = await quick;
    late();
    expect(await slow).toBe(renewed);
    expect(t.api.requestToken).toHaveBeenCalledTimes(2);
    t.session.stop();
  });
});

describe("listeners", () => {
  it("one that throws does not fail the sign-in or the others", async () => {
    const report = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("reportError", undefined);
    const t = await scripted();
    const seen: string[] = [];
    t.session.subscribe(() => {
      throw new Error("render failed");
    });
    t.session.subscribe(() => seen.push(t.session.getState().status));
    await t.session.start();
    expect(seen).toEqual(["signing-in", "ready"]);
    expect(report).toHaveBeenCalledTimes(2);
    report.mockRestore();
    t.session.stop();
  });
});
