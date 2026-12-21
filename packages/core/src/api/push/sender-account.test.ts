/** FB-95: one `account` push per provider for an account alert (see the sender's header). */
import { EventTypes } from "@agent-hub/contract";
import { beforeEach, describe, expect, it } from "vitest";
import { FakeSend, FakeTimers } from "../../../test/support/push.ts";
import { EventBus } from "../../events/bus.ts";
import { createLogger } from "../../log.ts";
import type { PushRow } from "../../store/push.ts";
import { type AccountAlert, PushSender, type PushStore } from "./sender.ts";

const A = "https://push.example.test/a";

const rowOf = (): PushRow => ({
  deviceId: "dev_a",
  endpoint: A,
  p256dh: "k",
  auth: "a",
  createdAt: 0,
  lastOkAt: null,
  failures: 0,
  failingSince: null,
});

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function rig(bootAlerts: AccountAlert[] = []) {
  const timers = new FakeTimers();
  timers.time = 1_000_000;
  const send = new FakeSend();
  const alerts: AccountAlert[] = [...bootAlerts];
  const store: PushStore = {
    list: () => [rowOf()],
    get: () => rowOf(),
    ok: () => {},
    failed: () => {},
    remove: () => false,
  };
  const bus = new EventBus({ epoch: "ep_test" });
  const sender = new PushSender({
    openRequests: () => [],
    accountAlerts: () => alerts.map((alert) => ({ ...alert })),
    store,
    send: send.send,
    endpointOk: () => true,
    onRemoved: () => {},
    timers,
    now: timers.now,
    delayMs: 3000,
    log: createLogger({ dir: null, mirrorToStderr: true, stderr: () => {} }),
  });
  sender.watch(bus);
  const session = (id: string, state: string, alert: string | null, provider = "claude") =>
    ({ sessionId: id, state, alert, provider }) as never;
  const publish = (id: string, state: string, alert: string | null, provider = "claude") => {
    bus.publish(EventTypes.sessionUpdated, { session: session(id, state, alert, provider) });
  };
  const advance = async (ms: number) => {
    timers.advance(ms);
    await flush();
  };
  return { sender, send, alerts, publish, advance };
}

describe("account push", () => {
  let r: ReturnType<typeof rig>;
  beforeEach(() => {
    r = rig();
  });

  it("sends one content-free push for two sessions of a provider, after the delay", async () => {
    r.alerts.push({ provider: "claude", quiet: false }, { provider: "claude", quiet: false });
    r.publish("s1", "idle", "signed_out");
    r.publish("s2", "idle", "signed_out");
    await r.advance(2999);
    expect(r.send.sent).toHaveLength(0);
    await r.advance(1);
    expect(r.send.sent).toHaveLength(1);
    const [sent] = r.send.sent;
    expect(sent?.payload.t).toBe("account");
    expect(sent?.payload.id).toMatch(/^acc_[0-9a-f]{24}$/);
    expect(JSON.stringify(sent?.payload)).not.toMatch(/claude|s1|s2/);
  });

  it("sends nothing when the alert is gone by then, or the project is inactive", async () => {
    r.alerts.push({ provider: "claude", quiet: false });
    r.publish("s1", "idle", "signed_out");
    await r.advance(1000);
    r.alerts.length = 0;
    await r.advance(5000);
    expect(r.send.sent).toHaveLength(0);
    const quiet = rig();
    quiet.alerts.push({ provider: "claude", quiet: true });
    quiet.publish("s1", "idle", "signed_out");
    await quiet.advance(5000);
    expect(quiet.send.sent).toHaveLength(0);
  });

  it("a retry (alert cleared and set again) gives no second push; a good turn rearms", async () => {
    r.alerts.push({ provider: "claude", quiet: false });
    r.publish("s1", "idle", "signed_out");
    await r.advance(3000);
    expect(r.send.sent).toHaveLength(1);
    // The retry: a new turn clears the alert, it fails again.
    r.alerts.length = 0;
    r.publish("s1", "working", null);
    r.alerts.push({ provider: "claude", quiet: false });
    r.publish("s1", "idle", "signed_out");
    await r.advance(10_000);
    expect(r.send.sent).toHaveLength(1);
    // A turn ends well, later the alert comes back.
    r.alerts.length = 0;
    r.publish("s1", "working", null);
    r.publish("s1", "idle", null);
    r.alerts.push({ provider: "claude", quiet: false });
    r.publish("s1", "working", null);
    r.publish("s1", "idle", "account_problem");
    await r.advance(3000);
    expect(r.send.sent).toHaveLength(2);
  });

  it("is one push per provider", async () => {
    r.alerts.push({ provider: "claude", quiet: false }, { provider: "other", quiet: false });
    r.publish("s1", "idle", "signed_out");
    r.publish("o1", "idle", "account_problem", "other");
    await r.advance(3000);
    expect(r.send.sent).toHaveLength(2);
  });

  it("an alert stored before the restart counts as already pushed", async () => {
    const boot = rig([{ provider: "claude", quiet: false }]);
    boot.sender.start(boot.send ? 1_000_000 : 0);
    boot.publish("s1", "idle", "signed_out");
    await boot.advance(10_000);
    expect(boot.send.sent).toHaveLength(0);
  });

  it("a quiet alert at start does not count as pushed (FB-95 review)", async () => {
    const boot = rig([{ provider: "claude", quiet: true }]);
    boot.sender.start(1_000_000);
    boot.alerts.length = 0;
    boot.alerts.push({ provider: "claude", quiet: false });
    boot.publish("s1", "idle", "signed_out");
    await boot.advance(3000);
    expect(boot.send.sent).toHaveLength(1);
  });

  it("an alert that is gone when the timer fires is forgotten, so the retry's failure still pushes", async () => {
    r.alerts.push({ provider: "claude", quiet: false });
    r.publish("s1", "idle", "signed_out");
    await r.advance(1000);
    r.alerts.length = 0; // the retry started: the alert cleared
    r.publish("s1", "working", null);
    await r.advance(2000);
    expect(r.send.sent).toHaveLength(0);
    r.alerts.push({ provider: "claude", quiet: false });
    r.publish("s1", "idle", "signed_out");
    await r.advance(3000);
    expect(r.send.sent).toHaveLength(1);
  });

  it("only a turn that ends with no alert re-arms, not one that ends with turn_error", async () => {
    r.alerts.push({ provider: "claude", quiet: false });
    r.publish("s1", "idle", "signed_out");
    await r.advance(3000);
    expect(r.send.sent).toHaveLength(1);
    r.alerts.length = 0;
    r.publish("s1", "working", null);
    r.publish("s1", "idle", "turn_error"); // an old host: no error code
    r.alerts.push({ provider: "claude", quiet: false });
    r.publish("s1", "working", null);
    r.publish("s1", "idle", "signed_out");
    await r.advance(10_000);
    expect(r.send.sent).toHaveLength(1);
  });
});
