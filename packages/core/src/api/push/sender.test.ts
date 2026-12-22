import { EventTypes } from "@agent-hub/contract";
import { beforeEach, describe, expect, it } from "vitest";
import { FakeSend, FakeTimers } from "../../../test/support/push.ts";
import { EventBus } from "../../events/bus.ts";
import { createLogger } from "../../log.ts";
import type { PushRow } from "../../store/push.ts";
import { type OpenRequest, PushSender, type PushStore } from "./sender.ts";

const A = "https://push.example.test/a";
const B = "https://push.example.test/b";

function row(deviceId: string, endpoint: string): PushRow {
  return {
    deviceId,
    endpoint,
    p256dh: "k",
    auth: "a",
    createdAt: 0,
    lastOkAt: null,
    failures: 0,
    failingSince: null,
  };
}

class MemoryStore implements PushStore {
  rows = new Map<string, PushRow>();
  list = () => [...this.rows.values()];
  get = (deviceId: string) => this.rows.get(deviceId) ?? null;
  ok = (deviceId: string, endpoint: string, at: number) => {
    const r = this.rows.get(deviceId);
    if (r?.endpoint === endpoint) {
      this.rows.set(deviceId, { ...r, failures: 0, failingSince: null, lastOkAt: at });
    }
  };
  failed = (deviceId: string, endpoint: string, at: number) => {
    const r = this.rows.get(deviceId);
    if (r?.endpoint === endpoint) {
      this.rows.set(deviceId, {
        ...r,
        failures: r.failures + 1,
        failingSince: r.failingSince ?? at,
      });
    }
  };
  remove = (deviceId: string, endpoint: string) =>
    this.rows.get(deviceId)?.endpoint === endpoint && this.rows.delete(deviceId);
}

interface Rig {
  sender: PushSender;
  store: MemoryStore;
  send: FakeSend;
  timers: FakeTimers;
  open: OpenRequest[];
  removed: string[];
  bus: EventBus;
  logs: string[];
}

function rig(delayMs = 3000): Rig {
  const timers = new FakeTimers();
  timers.time = 1_000_000;
  const store = new MemoryStore();
  const send = new FakeSend();
  const open: OpenRequest[] = [];
  const removed: string[] = [];
  const logs: string[] = [];
  const bus = new EventBus({ epoch: "ep_test" });
  const sender = new PushSender({
    openRequests: () => open.map((request) => ({ ...request })),
    store,
    send: send.send,
    endpointOk: (endpoint) => endpoint.startsWith("https://push.example.test/"),
    onRemoved: (id) => removed.push(id),
    timers,
    now: timers.now,
    delayMs,
    log: createLogger({ dir: null, mirrorToStderr: true, stderr: (line) => logs.push(line) }),
  });
  sender.watch(bus);
  return { sender, store, send, timers, open, removed, bus, logs };
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Advances the fake clock in steps, letting pending sends settle after each one. */
async function advance(r: Rig, ms: number): Promise<void> {
  let left = ms;
  while (left > 0) {
    const step = Math.min(left, 500);
    r.timers.advance(step);
    await flush();
    left -= step;
  }
  if (ms === 0) {
    r.timers.advance(0);
    await flush();
  }
}

const opened = (r: Rig, id: string, at = r.timers.time) => {
  r.open.push({ id, openedAt: at });
  r.bus.publish(EventTypes.attentionOpened, { attention: {} });
};
const resolved = (r: Rig, id: string) => {
  r.open.splice(
    r.open.findIndex((request) => request.id === id),
    1,
  );
  r.bus.publish(EventTypes.attentionResolved, { attention: {} });
};

describe("push sender", () => {
  let r: Rig;
  beforeEach(() => {
    r = rig();
    r.store.rows.set("dev_a", row("dev_a", A));
    r.store.rows.set("dev_b", row("dev_b", B));
  });

  it("sends one push per subscribed device after the delay, not before", async () => {
    opened(r, "att_1");
    await advance(r, 2999);
    expect(r.send.sent).toHaveLength(0);
    await advance(r, 1);
    expect(r.send.sent.map((s) => s.endpoint).sort()).toEqual([A, B]);
    expect(r.send.sent.every((s) => s.payload.t === "attention" && s.payload.id === "att_1")).toBe(
      true,
    );
    await advance(r, 60_000);
    expect(r.send.sent).toHaveLength(2);
  });

  it("never pushes a request opened quiet, even if it stops being quiet later", async () => {
    r.open.push({ id: "att_q", openedAt: r.timers.time, quiet: true });
    r.bus.publish(EventTypes.attentionOpened, { attention: {} });
    await advance(r, 1000);
    r.open[0] = { id: "att_q", openedAt: r.timers.time - 1000 };
    r.bus.publish(EventTypes.attentionOpened, { attention: {} });
    await advance(r, 60_000);
    expect(r.send.sent).toHaveLength(0);
  });

  it("sends nothing when the project went inactive during the delay", async () => {
    opened(r, "att_1");
    await advance(r, 1000);
    r.open[0] = { id: "att_1", openedAt: r.open[0]?.openedAt ?? 0, quiet: true };
    await advance(r, 60_000);
    expect(r.send.sent).toHaveLength(0);
  });

  it("pushes a request whose computer went away during the delay, once, when it returns", async () => {
    opened(r, "att_1");
    const at = r.timers.time;
    const update = (away: boolean) => {
      r.open[0] = { id: "att_1", openedAt: at, away };
      r.bus.publish(EventTypes.attentionUpdated, { attention: {} });
    };
    await advance(r, 1000);
    update(true);
    await advance(r, 600_000);
    expect(r.send.sent).toHaveLength(0);
    update(false);
    await advance(r, 500);
    expect(r.send.sent).toHaveLength(2);
    // Away and back again: it had its push.
    update(true);
    update(false);
    await advance(r, 60_000);
    expect(r.send.sent).toHaveLength(2);
  });

  it("does not push a request that ended while its computer was away", async () => {
    r.open.push({ id: "att_1", openedAt: r.timers.time, away: true });
    r.bus.publish(EventTypes.attentionOpened, { attention: {} });
    await advance(r, 10_000);
    resolved(r, "att_1");
    await advance(r, 60_000);
    expect(r.send.sent).toHaveLength(0);
  });

  it("sends nothing for a request answered before the delay", async () => {
    opened(r, "att_1");
    await advance(r, 1000);
    resolved(r, "att_1");
    await advance(r, 10_000);
    expect(r.send.sent).toHaveLength(0);
    expect(r.timers.count).toBe(0);
  });

  it("checks that the request is still open when the delay ends, even without a resolve event", async () => {
    opened(r, "att_1");
    r.open.length = 0; // resolved while the bus was held: no event reached the sender
    await advance(r, 5000);
    expect(r.send.sent).toHaveLength(0);
  });

  it("finds a request opened while the bus was held when it is released", async () => {
    r.bus.hold();
    r.open.push({ id: "att_held", openedAt: r.timers.time });
    r.bus.publish(EventTypes.attentionOpened, { attention: {} });
    await advance(r, 5000);
    expect(r.send.sent).toHaveLength(0);
    r.bus.release("reconcile");
    await advance(r, 3000);
    expect(r.send.sent).toHaveLength(2);
  });

  it("does not push twice for the same request", async () => {
    opened(r, "att_1");
    r.bus.publish(EventTypes.attentionUpdated, { attention: {} });
    r.sender.scan();
    await advance(r, 10_000);
    expect(r.send.sent).toHaveLength(2);
  });

  it("deletes the row on 410 and retries a 500 once after 30 s, counting each failure", async () => {
    r.send.outcomes.set(A, { ok: false, status: 410, code: "http_410" });
    r.send.outcomes.set(B, { ok: false, status: 500, code: "http_500" });
    opened(r, "att_1");
    await advance(r, 3000);
    expect(r.removed).toEqual(["dev_a"]);
    expect(r.store.get("dev_a")).toBeNull();
    expect(r.store.get("dev_b")?.failures).toBe(1);
    expect(r.send.sent.filter((s) => s.endpoint === B)).toHaveLength(1);
    await advance(r, 29_999);
    expect(r.send.sent.filter((s) => s.endpoint === B)).toHaveLength(1);
    await advance(r, 1);
    expect(r.send.sent.filter((s) => s.endpoint === B)).toHaveLength(2);
    expect(r.store.get("dev_b")?.failures).toBe(2);
    await advance(r, 120_000);
    expect(r.send.sent.filter((s) => s.endpoint === B)).toHaveLength(2);
  });

  it("does not retry when the request was answered meanwhile", async () => {
    r.send.outcomes.set(B, { ok: false, status: 429, code: "http_429" });
    opened(r, "att_1");
    await advance(r, 3000);
    resolved(r, "att_1");
    await advance(r, 60_000);
    expect(r.send.sent.filter((s) => s.endpoint === B)).toHaveLength(1);
  });

  it("reaches neither a pending retry nor the next request after the device is revoked", async () => {
    r.send.outcomes.set(B, { ok: false, status: 500, code: "http_500" });
    opened(r, "att_1");
    await advance(r, 3000);
    r.store.remove("dev_b", B); // revoke: the row cascades away
    await advance(r, 30_000);
    expect(r.send.sent.filter((s) => s.endpoint === B)).toHaveLength(1);
    opened(r, "att_2");
    await advance(r, 3000);
    expect(r.send.sent.filter((s) => s.endpoint === B)).toHaveLength(1);
  });

  it("resets failures on success", async () => {
    r.send.outcomes.set(A, { ok: false, status: 500, code: "http_500" });
    opened(r, "att_1");
    await advance(r, 3000);
    expect(r.store.get("dev_a")?.failures).toBe(1);
    expect(r.store.get("dev_a")?.failingSince).not.toBeNull();
    r.send.outcomes.delete(A);
    await advance(r, 30_000);
    expect(r.store.get("dev_a")).toMatchObject({ failures: 0, failingSince: null });
  });

  it("counts a network error as a failure and logs the code only", async () => {
    r.send.outcomes.set(A, { ok: false, status: null, code: "ECONNRESET" });
    opened(r, "att_1");
    await advance(r, 3000);
    expect(r.store.get("dev_a")?.failures).toBe(1);
    const log = r.logs.join("");
    expect(log).toContain("ECONNRESET");
    expect(log).toContain("dev_a");
    expect(log).not.toContain("push.example.test");
  });

  it("refuses an endpoint that no longer passes the check, without sending", async () => {
    r.store.rows.set("dev_a", row("dev_a", "https://elsewhere.test/a"));
    opened(r, "att_1");
    await advance(r, 3000);
    expect(r.send.sent.map((s) => s.endpoint)).toEqual([B]);
    expect(r.store.get("dev_a")?.failures).toBe(1);
  });

  it("test push: one attempt to one device, no retry, same shape", async () => {
    r.send.outcomes.set(A, { ok: false, status: 500, code: "http_500" });
    expect(await r.sender.sendTest("dev_a")).toEqual({ delivered: false });
    expect(await r.sender.sendTest("dev_b")).toEqual({ delivered: true });
    expect(await r.sender.sendTest("dev_x")).toBe("not_subscribed");
    await advance(r, 120_000);
    expect(r.send.sent).toHaveLength(2);
    expect(r.send.sent.every((s) => s.payload.t === "test")).toBe(true);
  });

  it("deletes the row on a 404 test push", async () => {
    r.send.outcomes.set(A, { ok: false, status: 404, code: "http_404" });
    await r.sender.sendTest("dev_a");
    expect(r.removed).toEqual(["dev_a"]);
  });

  it("a late answer for an old endpoint touches neither a newer row nor announces", async () => {
    r.send.outcomes.set(A, { ok: false, status: 410, code: "http_410" });
    // The device re-subscribed while the old push was in flight.
    r.send.onSend = () => r.store.rows.set("dev_a", row("dev_a", "https://push.example.test/new"));
    opened(r, "att_1");
    await advance(r, 3000);
    expect(r.removed).toEqual([]);
    expect(r.store.get("dev_a")?.endpoint).toBe("https://push.example.test/new");
  });

  it("stop cancels everything", async () => {
    opened(r, "att_1");
    r.sender.stop();
    await advance(r, 60_000);
    expect(r.send.sent).toHaveLength(0);
    expect(r.timers.count).toBe(0);
  });
});

describe("push sender at boot", () => {
  it("skips a request opened before the restart window and re-schedules a recent one", async () => {
    const r = rig();
    r.store.rows.set("dev_a", row("dev_a", A));
    r.open.push({ id: "att_old", openedAt: r.timers.time - 61_000 });
    r.open.push({ id: "att_new", openedAt: r.timers.time - 10_000 });
    r.sender.start();
    await advance(r, 0);
    await advance(r, 5000);
    expect(r.send.sent.map((s) => s.payload.id)).toEqual(["att_new"]);
    r.sender.scan();
    await advance(r, 60_000);
    expect(r.send.sent).toHaveLength(1);
  });

  it("with a 60 s delay a request opened 30 s before boot waits the remaining 30 s", async () => {
    const r = rig(60_000);
    r.store.rows.set("dev_a", row("dev_a", A));
    r.open.push({ id: "att_1", openedAt: r.timers.time - 30_000 });
    r.sender.start();
    await advance(r, 29_999);
    expect(r.send.sent).toHaveLength(0);
    await advance(r, 1);
    expect(r.send.sent).toHaveLength(1);
  });

  it("uses the boot time for the window: a request opened during the reconcile is scheduled", async () => {
    const r = rig();
    r.store.rows.set("dev_a", row("dev_a", A));
    const bootAt = r.timers.time - 120_000; // the reconcile took two minutes
    r.open.push({ id: "att_during", openedAt: bootAt + 90_000 });
    r.open.push({ id: "att_before", openedAt: bootAt - 61_000 });
    r.sender.start(bootAt);
    await advance(r, 5000);
    expect(r.send.sent.map((s) => s.payload.id)).toEqual(["att_during"]);
  });
});
