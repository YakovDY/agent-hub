/**
 * Sign-in with a record the old code wrote: the same device, the same key, nothing lost. The
 * behaviour of the session itself is covered by the web client's tests of its subclass.
 */
import { createPublicKey, createVerify } from "node:crypto";
import { authChallengeMessage, type Device } from "@agent-hub/contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type DeviceRecord, indexedDbStore, memoryStore } from "../src/device-store.ts";
import { DeviceSession } from "../src/session.ts";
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
