/**
 * Push alerts of this device (E06 AD-74, AD-75): turn on (permission, the hub's key, the
 * browser's subscription, `push.subscribe`), turn off, send a test alert, and re-subscribe on
 * open when this device wants alerts but the core holds no subscription (a new key or a
 * dropped row). Every browser API and call is injected; a missing one costs only the feature.
 */
import { ApiError } from "../api/client.ts";
import type { AlertsLayout } from "../auth/device-store.ts";

export const UNSUPPORTED_NOTE = "This browser cannot receive push alerts here.";
export const BLOCKED_NOTE = "Blocked by the browser";
export const FAILED_NOTE = "Alerts could not be turned on.";
export const OFF_FAILED_NOTE = "Alerts could not be turned off.";
export const TEST_SENT_NOTE = "Test alert sent.";
export const TEST_UNDELIVERED_NOTE = "The push service did not accept the test alert.";
export const TEST_FAILED_NOTE = "The test alert could not be sent.";
export const DISABLED_NOTE = "Push alerts are turned off on the hub.";

/** The browser's push subscription as the page uses it. */
export interface BrowserSubscription {
  endpoint: string;
  toJSON(): { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
  unsubscribe(): Promise<boolean>;
}

export interface PushBrowser {
  /** Notification, service worker and Push API all exist. */
  supported(): boolean;
  permission(): NotificationPermission;
  requestPermission(): Promise<NotificationPermission>;
  getSubscription(): Promise<BrowserSubscription | null>;
  subscribe(applicationServerKey: Uint8Array): Promise<BrowserSubscription>;
  /**
   * Runs `work` while no other window of this browser does: they share one subscription.
   * Omitted or unsupported, it runs at once.
   */
  exclusive?<T>(work: () => Promise<T>): Promise<T>;
}

export interface PushAlertsDeps {
  browser: PushBrowser;
  session: {
    authed<T>(call: (token: string) => Promise<T>): Promise<T>;
    alertsLayout(): AlertsLayout | null;
    /** The choice as stored now, so another window's change is seen. */
    alertsStored(): Promise<AlertsLayout | null>;
    setAlerts(layout: AlertsLayout | null): Promise<void>;
    /** The core's view: this device holds a push subscription there. */
    corePush(): "on" | "off" | null;
    /** Records what the core confirmed, so the switch follows even before `device.updated`. */
    markPush(push: "on" | "off"): void;
  };
  api: {
    fetchPushKey(token: string): Promise<string>;
    pushSubscribe(
      token: string,
      subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
    ): Promise<void>;
    pushUnsubscribe(token: string): Promise<void>;
    pushTest(token: string): Promise<boolean>;
  };
  /** The layout of the page asking (`phone` under `/m/`). */
  layout(): AlertsLayout;
}

export interface AlertsView {
  supported: boolean;
  /** The core reports a subscription for this device. */
  on: boolean;
  note: string | null;
}

export function base64urlToBytes(text: string): Uint8Array {
  const padded = text.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function failureNote(error: unknown, fallback: string): string {
  if (error instanceof ApiError && error.code === "push_disabled") return DISABLED_NOTE;
  return fallback;
}

export class PushAlerts {
  private readonly deps: PushAlertsDeps;
  private reconciling: Promise<void> | null = null;
  private readonly listeners = new Set<() => void>();
  private note: string | null = null;

  constructor(deps: PushAlertsDeps) {
    this.deps = deps;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** The last note (a failure or the test result), for the switch to show. */
  getNote = (): string | null => this.note;

  private setNote(note: string | null): void {
    this.note = note;
    for (const listener of this.listeners) listener();
  }

  view(): AlertsView {
    const { browser, session } = this.deps;
    if (!browser.supported()) return { supported: false, on: false, note: UNSUPPORTED_NOTE };
    const on = session.corePush() === "on";
    if (!on && session.alertsLayout() !== null && browser.permission() === "denied") {
      return { supported: true, on: false, note: BLOCKED_NOTE };
    }
    return { supported: true, on, note: this.note };
  }

  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const { browser } = this.deps;
    return browser.exclusive ? browser.exclusive(work) : work();
  }

  /** A new subscription with the hub's key; an existing (possibly dead) one is dropped first. */
  private async browserSubscription(key: Uint8Array): Promise<BrowserSubscription> {
    const { browser } = this.deps;
    await (await browser.getSubscription())?.unsubscribe();
    return browser.subscribe(key);
  }

  private async register(): Promise<void> {
    const { session, api } = this.deps;
    const key = base64urlToBytes(await session.authed((token) => api.fetchPushKey(token)));
    const subscription = await this.browserSubscription(key);
    const { endpoint, keys } = subscription.toJSON();
    if (!endpoint || !keys?.p256dh || !keys.auth) throw new Error("incomplete subscription");
    const { p256dh, auth } = keys;
    await session.authed((token) => api.pushSubscribe(token, { endpoint, keys: { p256dh, auth } }));
    session.markPush("on");
  }

  /**
   * Turns alerts on. Call it straight from the click handler: the permission request needs the
   * user's click. The choice is kept only after the core accepted the subscription.
   */
  async turnOn(): Promise<void> {
    const { browser, session } = this.deps;
    this.setNote(null);
    if (!browser.supported()) return this.setNote(UNSUPPORTED_NOTE);
    let permission: NotificationPermission;
    try {
      permission = await browser.requestPermission();
    } catch {
      permission = "denied";
    }
    if (permission !== "granted") return this.setNote(BLOCKED_NOTE);
    try {
      await this.exclusive(async () => {
        await this.register();
        await session.setAlerts(this.deps.layout());
      });
      this.setNote(null);
    } catch (error) {
      this.setNote(failureNote(error, FAILED_NOTE));
    }
  }

  /** Turns alerts off: the core's row first, then the browser's subscription. */
  turnOff(): Promise<void> {
    return this.exclusive(() => this.unregister());
  }

  private async unregister(): Promise<void> {
    const { browser, session, api } = this.deps;
    this.setNote(null);
    // The choice goes first, so no re-subscribe (here or in another window) undoes the switch.
    let previous: AlertsLayout | null = null;
    try {
      previous = await session.alertsStored();
      await session.setAlerts(null);
    } catch {
      return this.setNote(OFF_FAILED_NOTE);
    }
    try {
      await session.authed((token) => api.pushUnsubscribe(token));
    } catch {
      if (previous !== null) await session.setAlerts(previous).catch(() => {});
      return this.setNote(OFF_FAILED_NOTE);
    }
    session.markPush("off");
    try {
      await (await browser.getSubscription())?.unsubscribe();
    } catch {
      // The core no longer sends; a leftover browser subscription is harmless.
    }
    this.setNote(null);
  }

  /** "Send a test alert": one push to this device only. */
  async sendTest(): Promise<void> {
    const { session, api } = this.deps;
    try {
      const delivered = await session.authed((token) => api.pushTest(token));
      this.setNote(delivered ? TEST_SENT_NOTE : TEST_UNDELIVERED_NOTE);
    } catch (error) {
      this.setNote(failureNote(error, TEST_FAILED_NOTE));
    }
  }

  /**
   * On open: this device wants alerts but the core holds no subscription (a new key, a dropped
   * row), so subscribe again, without asking for permission. One run at a time; a failure
   * leaves the switch off and waits for the next open.
   */
  reconcile(): Promise<void> {
    if (this.reconciling) return this.reconciling;
    const { browser, session } = this.deps;
    if (
      session.corePush() !== "off" ||
      !browser.supported() ||
      browser.permission() !== "granted"
    ) {
      return Promise.resolve();
    }
    this.reconciling = this.exclusive(async () => {
      // Another window may have changed the choice or subscribed while this one waited.
      if ((await session.alertsStored()) === null || session.corePush() !== "off") return;
      await this.register();
    })
      .catch(() => {})
      .finally(() => {
        this.reconciling = null;
      });
    return this.reconciling;
  }
}

/** The browser's Push API, feature-detected; the registration is the page's own worker. */
export function browserPushApi(): PushBrowser {
  const hasPush = () =>
    typeof Notification !== "undefined" &&
    typeof navigator !== "undefined" &&
    "serviceWorker" in navigator &&
    typeof PushManager !== "undefined";
  const registration = async () => {
    const found = await navigator.serviceWorker.getRegistration();
    if (!found) throw new Error("no service worker");
    return found;
  };
  const wrap = (subscription: PushSubscription): BrowserSubscription => ({
    endpoint: subscription.endpoint,
    toJSON: () => subscription.toJSON(),
    unsubscribe: () => subscription.unsubscribe(),
  });
  return {
    supported: hasPush,
    exclusive: async (work) =>
      navigator.locks ? await navigator.locks.request("agent-hub-push", work) : await work(),
    permission: () => (typeof Notification === "undefined" ? "denied" : Notification.permission),
    requestPermission: () => Notification.requestPermission(),
    getSubscription: async () => {
      const found = await (await registration()).pushManager.getSubscription();
      return found ? wrap(found) : null;
    },
    subscribe: async (applicationServerKey) =>
      wrap(
        await (await registration()).pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: applicationServerKey as BufferSource,
        }),
      ),
  };
}
