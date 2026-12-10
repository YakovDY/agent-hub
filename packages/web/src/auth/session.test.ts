import type { AuthTokenResponse, Device } from "@agent-hub/contract";
import { describe, expect, it, vi } from "vitest";
import { ApiError, NetworkError } from "../api/client.ts";
import { DesktopNotifier } from "../notify/desktop.ts";
import type { DeviceRecord, DeviceStore } from "./device-store.ts";
import { NotPairedError, Session, type SessionDeps } from "./session.ts";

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

  it("keeps the desktop notifications choice in the record across a reload (E03 AD-57)", async () => {
    const { session, store, api } = setup();
    await session.pair("c", "n");
    expect(store.record?.notify).toBeUndefined();
    expect(session.notifyEnabled()).toBe(false); // absent = off
    const keyPair = store.record?.keyPair;
    await session.setNotify(true);
    expect(store.record).toMatchObject({ deviceId: DEVICE.deviceId, notify: true });
    expect(store.record?.keyPair).toBe(keyPair);
    expect(session.notifyEnabled()).toBe(true);
    const reload = async () => {
      const next = new Session({
        store,
        api: api as unknown as SessionDeps["api"],
        subtle: globalThis.crypto.subtle,
        now: Date.now,
      });
      await next.start();
      return next;
    };
    const reloaded = await reload();
    expect(reloaded.notifyEnabled()).toBe(true);
    await reloaded.setNotify(false);
    expect((await reload()).notifyEnabled()).toBe(false);
    expect(store.record?.notify).toBe(false);
  });

  it("turned off in another window: this window's notifier shows nothing more (criterion 4)", async () => {
    const { session, store, api } = setup();
    await session.pair("c", "n");
    await session.setNotify(true);
    const other = new Session({
      store,
      api: api as unknown as SessionDeps["api"],
      subtle: globalThis.crypto.subtle,
      now: Date.now,
    });
    await other.start();
    const shown: string[] = [];
    const notifier = new DesktopNotifier({
      enabled: () => session.notifyStored(),
      permission: () => "granted",
      focused: () => false,
      registration: async () => ({
        showNotification: async (_title: string, options: NotificationOptions = {}) => {
          shown.push(options.tag ?? "");
        },
        getNotifications: async () => [],
      }),
      projectName: () => null,
    });
    const opened = (id: string, seq: number) =>
      notifier.handle({
        epoch: "ep_01J9Z3K5V7X8Y9Z0A1B2C3D4E5",
        seq,
        type: "attention.opened",
        at: "2026-12-01T10:00:00.000Z",
        data: {
          attention: {
            id,
            sessionId: "s1",
            projectId: "prj_1",
            agentId: null,
            kind: "permission",
            toolName: "Bash",
            toolUseId: null,
            state: "open",
            channel: "host",
            answerable: true,
            answerAt: null,
            openedAt: "2026-12-01T10:00:00.000Z",
            resolvedAt: null,
            resolvedBy: null,
            decision: null,
            deviceName: null,
          },
        },
      });
    await opened("att_01J9Z3K5V7X8Y9Z0A1B2C3D4E5", 1);
    await other.setNotify(false);
    expect(session.notifyEnabled()).toBe(true); // this window's record is stale…
    await opened("att_01J9Z3K5V7X8Y9Z0A1B2C3D4E6", 2);
    expect(shown).toEqual(["att_01J9Z3K5V7X8Y9Z0A1B2C3D4E5"]); // …but the store decides
  });

  it("leaves the choice unchanged when saving it fails, and refuses without a record", async () => {
    const { session, store } = setup();
    await expect(session.setNotify(true)).rejects.toBeInstanceOf(NotPairedError);
    await session.pair("c", "n");
    store.save = async () => {
      throw new Error("IndexedDB unavailable");
    };
    await expect(session.setNotify(true)).rejects.toThrow("IndexedDB unavailable");
    expect(session.notifyEnabled()).toBe(false);
  });
});

describe("push alerts state (E06 story 3)", () => {
  async function ready() {
    const t = setup();
    await t.session.pair("K7QM-2XRT", "Mac sidebar");
    return t;
  }

  it("keeps the alerts layout in the device record and removes it again", async () => {
    const t = await ready();
    expect(t.session.alertsLayout()).toBeNull();
    await t.session.setAlerts("desktop");
    expect(t.session.alertsLayout()).toBe("desktop");
    expect(t.store.record?.alerts).toBe("desktop");
    await t.session.setAlerts(null);
    expect(t.store.record).not.toHaveProperty("alerts");
    expect(t.session.alertsLayout()).toBeNull();
  });

  it("changes the stored record, not a stale copy, when another window saved meanwhile", async () => {
    const t = await ready();
    // Another window turned notifications on and alerts on in the shared store.
    if (t.store.record) t.store.record = { ...t.store.record, notify: true, alerts: "desktop" };
    await t.session.setAlerts(null);
    expect(t.store.record?.notify).toBe(true);
    expect(t.store.record).not.toHaveProperty("alerts");
    expect(await t.session.alertsStored()).toBeNull();
    await t.session.setNotify(false);
    expect(t.store.record?.notify).toBe(false);
  });

  it("follows the core's push state from the token answer, markPush and device.updated", async () => {
    const t = await ready();
    expect(t.session.corePush()).toBe("off");
    t.session.markPush("on");
    expect(t.session.corePush()).toBe("on");
    t.session.applyDeviceUpdate({ ...DEVICE, push: "off", current: false });
    expect(t.session.corePush()).toBe("off");
    const state = t.session.getState();
    expect(state.status === "ready" && state.device.current).toBe(true);
    // another device's update changes nothing
    t.session.applyDeviceUpdate({ ...DEVICE, deviceId: "dev_other", push: "on", current: false });
    expect(t.session.corePush()).toBe("off");
  });
});
