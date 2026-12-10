import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client.ts";
import type { AlertsLayout } from "../auth/device-store.ts";
import {
  BLOCKED_NOTE,
  type BrowserSubscription,
  base64urlToBytes,
  DISABLED_NOTE,
  FAILED_NOTE,
  PushAlerts,
  type PushBrowser,
  TEST_SENT_NOTE,
  TEST_UNDELIVERED_NOTE,
  UNSUPPORTED_NOTE,
} from "./push.ts";

const KEY_TEXT =
  "BAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8gISIjJCUmJygpKissLS4vMDEyMzQ1Njc4OTo7PD0-P0A";
const KEY = base64urlToBytes(KEY_TEXT);

function subscription(): BrowserSubscription & {
  unsubscribe: ReturnType<typeof vi.fn>;
} {
  return {
    endpoint: "https://push.example.test/x",
    toJSON: () => ({ endpoint: "https://push.example.test/x", keys: { p256dh: "P", auth: "A" } }),
    unsubscribe: vi.fn(async () => true),
  };
}

function setup(
  options: {
    permission?: NotificationPermission;
    existing?: BrowserSubscription | null;
    supported?: boolean;
    layout?: AlertsLayout;
    alerts?: AlertsLayout | null;
    corePush?: "on" | "off" | null;
  } = {},
) {
  const state = {
    alerts: options.alerts ?? null,
    corePush: options.corePush === undefined ? ("off" as const) : options.corePush,
  };
  const made = subscription();
  const browser: PushBrowser & { subscribe: ReturnType<typeof vi.fn> } = {
    supported: () => options.supported ?? true,
    permission: () => options.permission ?? "default",
    requestPermission: vi.fn(async () => options.permission ?? "granted"),
    getSubscription: vi.fn(async () => options.existing ?? null),
    subscribe: vi.fn(async () => made),
  };
  const api = {
    fetchPushKey: vi.fn(async () => KEY_TEXT),
    pushSubscribe: vi.fn(async () => {}),
    pushUnsubscribe: vi.fn(async () => {}),
    pushTest: vi.fn(async () => true),
  };
  const listeners = new Set<() => void>();
  const session = {
    authed: <T>(call: (token: string) => Promise<T>) => call("tok"),
    alertsLayout: () => state.alerts,
    alertsStored: async () => state.alerts,
    setAlerts: vi.fn(async (layout: AlertsLayout | null) => {
      state.alerts = layout;
    }),
    corePush: () => state.corePush,
    markPush: vi.fn((push: "on" | "off") => {
      state.corePush = push;
      for (const listener of listeners) listener();
    }),
  };
  const alerts = new PushAlerts({
    browser,
    session,
    api,
    layout: () => options.layout ?? "phone",
  });
  // The session's listeners re-run the on-open re-subscribe, as app-state does.
  listeners.add(() => void alerts.reconcile());
  return { alerts, browser, api, session, state, made, listeners };
}

describe("turn on", () => {
  it("asks permission, subscribes with the hub's key, tells the core and keeps the layout", async () => {
    const t = setup({ layout: "desktop" });
    await t.alerts.turnOn();
    expect(t.browser.requestPermission).toHaveBeenCalled();
    expect(t.browser.subscribe).toHaveBeenCalledWith(KEY);
    expect(t.api.pushSubscribe).toHaveBeenCalledWith("tok", {
      endpoint: "https://push.example.test/x",
      keys: { p256dh: "P", auth: "A" },
    });
    expect(t.state.alerts).toBe("desktop");
    expect(t.alerts.view()).toEqual({ supported: true, on: true, note: null });
  });

  it("always replaces an existing browser subscription, so a dead endpoint is not stored again", async () => {
    const existing = subscription();
    const t = setup({ existing });
    await t.alerts.turnOn();
    expect(existing.unsubscribe).toHaveBeenCalled();
    expect(t.browser.subscribe).toHaveBeenCalledWith(KEY);
    expect(t.api.pushSubscribe).toHaveBeenCalledTimes(1);
  });

  it("stays off with a note when the browser blocks, lacks the API, or the core refuses", async () => {
    const blocked = setup({ permission: "denied" });
    await blocked.alerts.turnOn();
    expect(blocked.alerts.view().on).toBe(false);
    expect(blocked.alerts.getNote()).toBe(BLOCKED_NOTE);
    expect(blocked.api.pushSubscribe).not.toHaveBeenCalled();

    const unsupported = setup({ supported: false });
    await unsupported.alerts.turnOn();
    expect(unsupported.alerts.view()).toEqual({
      supported: false,
      on: false,
      note: UNSUPPORTED_NOTE,
    });

    const refused = setup();
    refused.api.pushSubscribe.mockRejectedValue(new ApiError(400, "push_endpoint_invalid", "x"));
    await refused.alerts.turnOn();
    expect(refused.alerts.getNote()).toBe(FAILED_NOTE);
    expect(refused.state.alerts).toBeNull();

    const disabled = setup();
    disabled.api.fetchPushKey.mockRejectedValue(new ApiError(409, "push_disabled", "x"));
    await disabled.alerts.turnOn();
    expect(disabled.alerts.getNote()).toBe(DISABLED_NOTE);
  });
});

describe("turn off and test", () => {
  it("tells the core, drops the browser subscription and forgets the layout", async () => {
    const existing = subscription();
    const t = setup({ existing, alerts: "phone", corePush: "on" });
    await t.alerts.turnOff();
    expect(t.api.pushUnsubscribe).toHaveBeenCalled();
    expect(existing.unsubscribe).toHaveBeenCalled();
    expect(t.state.alerts).toBeNull();
    expect(t.alerts.view().on).toBe(false);
  });

  it("does not turn itself back on: the choice is cleared before the session listeners run", async () => {
    const t = setup({ permission: "granted", alerts: "phone", corePush: "on" });
    await t.alerts.turnOff();
    await t.alerts.reconcile();
    expect(t.api.pushSubscribe).not.toHaveBeenCalled();
    expect(t.state.alerts).toBeNull();
    expect(t.alerts.view().on).toBe(false);
  });

  it("another window with a stale view reads the stored choice and stays off", async () => {
    const t = setup({ permission: "granted", alerts: "phone", corePush: "on" });
    const second = new PushAlerts({
      browser: t.browser,
      session: { ...t.session, alertsLayout: () => "phone" }, // its in-memory record is stale
      api: t.api,
      layout: () => "phone",
    });
    await t.alerts.turnOff();
    t.state.corePush = "off";
    await second.reconcile();
    expect(t.api.pushSubscribe).not.toHaveBeenCalled();
  });

  it("keeps alerts on when the core cannot be told", async () => {
    const t = setup({ alerts: "phone", corePush: "on" });
    t.api.pushUnsubscribe.mockRejectedValue(new Error("down"));
    await t.alerts.turnOff();
    expect(t.state.alerts).toBe("phone");
    expect(t.alerts.view().on).toBe(true);
  });

  it("reports the test alert result", async () => {
    const t = setup({ alerts: "phone", corePush: "on" });
    await t.alerts.sendTest();
    expect(t.alerts.getNote()).toBe(TEST_SENT_NOTE);
    t.api.pushTest.mockResolvedValue(false);
    await t.alerts.sendTest();
    expect(t.alerts.getNote()).toBe(TEST_UNDELIVERED_NOTE);
  });
});

describe("re-subscribe on open", () => {
  it("subscribes again, without asking, when this device wants alerts but the core has none", async () => {
    const t = setup({ permission: "granted", alerts: "phone", corePush: "off" });
    await t.alerts.reconcile();
    expect(t.browser.requestPermission).not.toHaveBeenCalled();
    expect(t.api.pushSubscribe).toHaveBeenCalledTimes(1);
    expect(t.alerts.view().on).toBe(true);
  });

  it("does nothing when alerts were never turned on, the core has a subscription, or permission is gone", async () => {
    for (const options of [
      { permission: "granted" as const, alerts: null, corePush: "off" as const },
      { permission: "granted" as const, alerts: "phone" as const, corePush: "on" as const },
      { permission: "denied" as const, alerts: "phone" as const, corePush: "off" as const },
      { permission: "granted" as const, alerts: "phone" as const, corePush: null },
    ]) {
      const t = setup(options);
      await t.alerts.reconcile();
      expect(t.api.pushSubscribe).not.toHaveBeenCalled();
    }
  });

  it("shows the switch off with the blocked note when permission was withdrawn", () => {
    const t = setup({ permission: "denied", alerts: "phone", corePush: "off" });
    expect(t.alerts.view()).toEqual({ supported: true, on: false, note: BLOCKED_NOTE });
  });

  it("runs once at a time and swallows a failure", async () => {
    const t = setup({ permission: "granted", alerts: "phone", corePush: "off" });
    t.api.pushSubscribe.mockRejectedValue(new Error("down"));
    await Promise.all([t.alerts.reconcile(), t.alerts.reconcile()]);
    expect(t.api.pushSubscribe).toHaveBeenCalledTimes(1);
    expect(t.alerts.view().on).toBe(false);
  });
});

describe("two windows", () => {
  it("does not subscribe again when alerts were turned off while it waited for the lock", async () => {
    const t = setup({ alerts: "phone", permission: "granted" });
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    t.browser.exclusive = async (work) => {
      await held;
      return work();
    };
    const waiting = t.alerts.reconcile();
    t.state.alerts = null;
    release();
    await waiting;
    expect(t.api.pushSubscribe).not.toHaveBeenCalled();
  });
});
