import {
  CommandRejected,
  type Device,
  ErrorEnvelope,
  type EventEnvelope,
  PushKey,
  PushSubscribeAccepted,
  PushTestAccepted,
} from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";
import { type DeviceClient, newCommandId } from "../support/device-client.ts";
import { subscriptionFor } from "../support/push.ts";

const ENDPOINT = "https://push.example.test/send/abc123";

async function subscribe(client: DeviceClient, endpoint = ENDPOINT) {
  return client.command("push.subscribe", {
    commandId: newCommandId(),
    subscription: subscriptionFor(endpoint),
  });
}

function pushOf(devices: Device[], deviceId: string | null): string | undefined {
  return devices.find((device) => device.deviceId === deviceId)?.push;
}

function rejection(result: { status: number; body: unknown }, status: number, code: string) {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  expect(CommandRejected.parse(result.body).error.code).toBe(code);
}

describe("push routes", () => {
  let api: TestApi;
  let events: EventEnvelope[];
  beforeEach(async () => {
    api = await createTestApi();
    events = [];
    api.bus.subscribe((event) => events.push(event));
  });
  afterEach(() => api.close());

  const updates = () => events.filter((event) => event.type === "device.updated");

  it("serves the VAPID key to a signed-in device only", async () => {
    const phone = await pairedDevice(api, "Phone");
    const result = await api.http({
      method: "GET",
      url: "/api/v1/push/key",
      token: phone.token ?? "",
    });
    expect(result.status).toBe(200);
    expect(PushKey.parse(result.body).vapidPublicKey).toHaveLength(87);
    const anonymous = await api.http({ method: "GET", url: "/api/v1/push/key" });
    expect(anonymous.status).toBe(401);
    expect(ErrorEnvelope.parse(anonymous.body).error.code).toBe("unauthenticated");
  });

  it("subscribes twice, then unsubscribes: one row, then none, and Device.push follows", async () => {
    const phone = await pairedDevice(api, "Phone");
    expect(pushOf(await phone.listDevices(), phone.deviceId)).toBe("off");

    const first = await subscribe(phone);
    expect(PushSubscribeAccepted.parse(first.body).status).toBe("accepted");
    await subscribe(phone, "https://push.example.test/send/second");
    const rows = api.db.prepare("SELECT endpoint FROM push_subscriptions").all();
    expect(rows).toEqual([{ endpoint: "https://push.example.test/send/second" }]);
    expect(pushOf(await phone.listDevices(), phone.deviceId)).toBe("on");
    expect(updates().at(-1)).toMatchObject({
      data: { device: { deviceId: phone.deviceId, push: "on", current: false } },
    });

    const off = await phone.command("push.unsubscribe", { commandId: newCommandId() });
    expect(off.status).toBe(200);
    expect(api.db.prepare("SELECT count(*) AS n FROM push_subscriptions").get()).toEqual({ n: 0 });
    expect(pushOf(await phone.listDevices(), phone.deviceId)).toBe("off");
    expect(updates().at(-1)).toMatchObject({ data: { device: { push: "off" } } });
  });

  it("refuses a LAN address, http, a foreign host, user info, a long endpoint and bad keys", async () => {
    const phone = await pairedDevice(api, "Phone");
    for (const endpoint of [
      "https://192.168.1.10/",
      "http://push.example.test/x",
      "https://push.evil.test/x",
      "https://user:pw@push.example.test/x",
      `https://push.example.test/${"a".repeat(2100)}`,
      "not a url",
    ]) {
      rejection(await subscribe(phone, endpoint), 400, "push_endpoint_invalid");
    }
    const badKeys = await phone.command("push.subscribe", {
      commandId: newCommandId(),
      subscription: { endpoint: ENDPOINT, keys: { p256dh: "AAAA", auth: "BBBB" } },
    });
    rejection(badKeys, 400, "push_endpoint_invalid");
    expect(api.db.prepare("SELECT count(*) AS n FROM push_subscriptions").get()).toEqual({ n: 0 });
  });

  it("moves a browser's subscription to the calling device and updates both", async () => {
    const first = await pairedDevice(api, "Old profile");
    const second = await pairedDevice(api, "New profile");
    await subscribe(first);
    events.length = 0;
    await subscribe(second);
    expect(api.db.prepare("SELECT device_id FROM push_subscriptions").all()).toEqual([
      { device_id: second.deviceId },
    ]);
    const ids = updates().map((event) => (event.data as { device: Device }).device.deviceId);
    expect(ids.sort()).toEqual([first.deviceId, second.deviceId].sort());
    const devices = await first.listDevices();
    expect(pushOf(devices, first.deviceId)).toBe("off");
    expect(pushOf(devices, second.deviceId)).toBe("on");
  });

  it("deletes the subscription with the device (revoke cascade)", async () => {
    const mac = await pairedDevice(api, "Mac");
    const phone = await pairedDevice(api, "Phone");
    await subscribe(phone);
    await mac.command("devices.revoke", { commandId: newCommandId(), deviceId: phone.deviceId });
    expect(api.db.prepare("SELECT count(*) AS n FROM push_subscriptions").get()).toEqual({ n: 0 });
  });

  it("never stores the endpoint in the command log or the logs", async () => {
    const phone = await pairedDevice(api, "Phone");
    await subscribe(phone);
    await phone.command("push.test", { commandId: newCommandId() });
    expect(JSON.stringify(api.db.prepare("SELECT * FROM commands").all())).not.toContain("abc123");
    expect(api.logLines.join("")).not.toContain("abc123");
  });

  it("sends a test push to the calling device only", async () => {
    const phone = await pairedDevice(api, "Phone");
    const tablet = await pairedDevice(api, "Tablet");
    await subscribe(phone, "https://push.example.test/send/phone");
    await subscribe(tablet, "https://push.example.test/send/tablet");
    const result = await phone.command("push.test", { commandId: newCommandId() });
    expect(PushTestAccepted.parse(result.body).result).toEqual({ delivered: true });
    expect(api.push.send.sent).toHaveLength(1);
    expect(api.push.send.sent[0]).toMatchObject({
      endpoint: "https://push.example.test/send/phone",
      payload: { v: 1, t: "test" },
    });
  });

  it("reports a failed test push as not delivered and a missing subscription as push_not_subscribed", async () => {
    const phone = await pairedDevice(api, "Phone");
    rejection(
      await phone.command("push.test", { commandId: newCommandId() }),
      409,
      "push_not_subscribed",
    );
    await subscribe(phone);
    api.push.send.outcomes.set(ENDPOINT, { ok: false, status: 500, code: "http_500" });
    const result = await phone.command("push.test", { commandId: newCommandId() });
    expect(PushTestAccepted.parse(result.body).result).toEqual({ delivered: false });
    expect(api.db.prepare("SELECT failures FROM push_subscriptions").get()).toEqual({
      failures: 1,
    });
  });
});

describe("push disabled", () => {
  let api: TestApi;
  beforeEach(async () => {
    api = await createTestApi({ push: { enabled: false } });
  });
  afterEach(() => api.close());

  it("refuses the key, subscribe and test with push_disabled", async () => {
    const phone = await pairedDevice(api, "Phone");
    const key = await api.http({
      method: "GET",
      url: "/api/v1/push/key",
      token: phone.token ?? "",
    });
    expect(key.status).toBe(409);
    expect(ErrorEnvelope.parse(key.body).error.code).toBe("push_disabled");
    rejection(await subscribe(phone), 409, "push_disabled");
    rejection(
      await phone.command("push.test", { commandId: newCommandId() }),
      409,
      "push_disabled",
    );
  });
});
