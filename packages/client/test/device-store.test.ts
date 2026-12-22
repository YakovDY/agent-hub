/** A browser paired by the old code stays paired: the same database, store, key and record. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { indexedDbStore, memoryStore } from "../src/device-store.ts";
import { fakeIndexedDb } from "./support/fake-indexeddb.ts";
import { indexedDbDeviceStore as oldStore } from "./support/old-device-store.ts";

let idb: ReturnType<typeof fakeIndexedDb>;
beforeEach(() => {
  idb = fakeIndexedDb();
  vi.stubGlobal("indexedDB", idb.factory);
});
afterEach(() => vi.unstubAllGlobals());

async function oldRecord() {
  const keyPair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
    "sign",
    "verify",
  ]);
  return {
    deviceId: "dev_01J9Z3K5V7X8Y9Z0A1B2C3D4E5",
    keyPair,
    name: "Mac sidebar",
    pairedAt: "2026-12-01T10:00:00.000Z",
    notify: true,
    alerts: "phone" as const,
  };
}

describe("device store", () => {
  it("reads a record written by the old code, choices and key included", async () => {
    const record = await oldRecord();
    await oldStore.save(record);
    expect(await indexedDbStore().load()).toBe(record);
    expect([...idb.databases.keys()]).toEqual(["agent-hub"]);
    expect([...(idb.databases.get("agent-hub")?.get("device")?.keys() ?? [])]).toEqual(["self"]);
  });

  it("writes where the old code reads, and clears only its own record", async () => {
    const record = await oldRecord();
    await indexedDbStore().save(record);
    expect(await oldStore.load()).toBe(record);
    idb.databases.get("agent-hub")?.get("device")?.set("meadow", { calm: true });
    await indexedDbStore().clear();
    expect(await oldStore.load()).toBeNull();
    expect(idb.databases.get("agent-hub")?.get("device")?.has("meadow")).toBe(true);
  });

  it("keeps a record in memory where there is no IndexedDB", async () => {
    const store = memoryStore();
    expect(await store.load()).toBeNull();
    const record = await oldRecord();
    await store.save(record);
    expect(await store.load()).toBe(record);
    await store.clear();
    expect(await store.load()).toBeNull();
  });
});
