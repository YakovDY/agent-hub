/**
 * The service worker's push module (E06 AD-74) driven with a fake `self`, `registration`,
 * `clients` and `indexedDB`: the fixed title, no body, tag = id, and what a tap opens.
 */
import { describe, expect, it, vi } from "vitest";
import swSource from "../../public/sw.js?raw";
import pushSource from "../../public/sw-push.js?raw";
import { t } from "../i18n/uk.ts";

const ID = "att_01J9Z3K5V7X8Y9Z0A1B2C3D4E5";

interface Shown {
  title: string;
  options: Record<string, unknown>;
}

function worker(
  options: { windows?: string[]; alerts?: "phone" | "desktop" | null; noDb?: boolean } = {},
) {
  const handlers = new Map<string, (event: unknown) => void>();
  const shown: Shown[] = [];
  const focused: string[] = [];
  const posted: Array<{ client: string; message: unknown }> = [];
  const openedWindows: string[] = [];
  interface FakeClient {
    url: string;
    focus: () => Promise<FakeClient | undefined>;
    postMessage: (message: unknown) => void;
  }
  const clients: FakeClient[] = (options.windows ?? []).map((url) => ({
    url,
    focus: async () => {
      focused.push(url);
      return clients.find((c) => c.url === url);
    },
    postMessage: (message: unknown) => {
      posted.push({ client: url, message });
    },
  }));
  const indexedDB = {
    open: () => {
      const request: {
        result?: unknown;
        onsuccess?: () => void;
        onerror?: () => void;
        onupgradeneeded?: () => void;
      } = {};
      queueMicrotask(() => {
        if (options.noDb) {
          request.onerror?.();
          return;
        }
        const record = options.alerts ? { alerts: options.alerts } : {};
        request.result = {
          close: () => {},
          transaction: () => ({
            objectStore: () => ({
              get: () => {
                const get: { result?: unknown; onsuccess?: () => void } = { result: record };
                queueMicrotask(() => get.onsuccess?.());
                return get;
              },
            }),
          }),
        };
        request.onsuccess?.();
      });
      return request;
    },
  };
  const scope = {
    location: { origin: "http://localhost:47800" },
    indexedDB,
    addEventListener: (type: string, handler: (event: unknown) => void) =>
      handlers.set(type, handler),
    registration: {
      showNotification: vi.fn(async (title: string, opts: Record<string, unknown>) => {
        shown.push({ title, options: opts });
      }),
    },
    clients: {
      matchAll: vi.fn(async () => clients),
      openWindow: vi.fn(async (path: string) => {
        openedWindows.push(path);
      }),
    },
  };
  new Function("self", pushSource)(scope);

  async function push(data: unknown) {
    let waited: Promise<unknown> = Promise.resolve();
    handlers.get("push")?.({
      data:
        data === undefined ? null : { json: () => (data instanceof Error ? throwing(data) : data) },
      waitUntil: (promise: Promise<unknown>) => {
        waited = promise;
      },
    });
    await waited;
  }
  async function tap(notification: { data?: unknown }) {
    let waited: Promise<unknown> = Promise.resolve();
    const closed = vi.fn();
    handlers.get("notificationclick")?.({
      notification: { ...notification, close: closed },
      waitUntil: (promise: Promise<unknown>) => {
        waited = promise;
      },
    });
    await waited;
    return closed;
  }
  return { push, tap, shown, focused, posted, openedWindows, scope };
}

function throwing(error: Error): never {
  throw error;
}

/** The payload as the core sends it: JSON padded with spaces to 128 bytes. */
const attention = (id = ID) => ({ v: 1, t: "attention", id });

describe("push (criterion 3)", () => {
  it("shows the fixed title with no body, tag = id, and no request text", async () => {
    const sw = worker();
    await sw.push(attention());
    expect(sw.shown).toEqual([
      {
        title: t("sw.attentionTitle"),
        options: { data: { id: ID, t: "attention" }, requireInteraction: false, tag: ID },
      },
    ]);
    expect(sw.shown[0]?.options).not.toHaveProperty("body");
  });

  it("shows the test title for a test push", async () => {
    const sw = worker();
    await sw.push({ v: 1, t: "test", id: "tst_abc" });
    expect(sw.shown[0]?.title).toBe(t("sw.testTitle"));
    expect(sw.shown[0]?.options).not.toHaveProperty("body");
  });

  it("shows the account title for an account push and opens the session list on a tap", async () => {
    const sw = worker();
    await sw.push({ v: 1, t: "account", id: "acc_abc" });
    expect(sw.shown[0]?.title).toBe(t("sw.accountTitle"));
    expect(sw.shown[0]?.options).not.toHaveProperty("body");
    await sw.tap({ data: { id: "acc_abc", t: "account" } });
    expect(sw.openedWindows).toEqual(["/m/"]);
    const desktop = worker({ alerts: "desktop" });
    await desktop.tap({ data: { id: "acc_abc", t: "account" } });
    expect(desktop.openedWindows).toEqual(["/"]);
  });

  it("still shows the fixed title for a push with no data or data that does not parse", async () => {
    for (const data of [undefined, new Error("not json"), "text", { t: "other" }, null]) {
      const sw = worker();
      await sw.push(data);
      expect(sw.shown, String(data)).toHaveLength(1);
      expect(sw.shown[0]?.title).toBe(t("sw.attentionTitle"));
      expect(sw.shown[0]?.options).not.toHaveProperty("tag");
      expect(sw.shown[0]?.options).not.toHaveProperty("body");
    }
  });

  it("ignores an id that is not a plain token", async () => {
    const sw = worker();
    await sw.push({ v: 1, t: "attention", id: "../../x?y" });
    expect(sw.shown[0]?.options).not.toHaveProperty("tag");
  });
});

describe("tapping an alert", () => {
  const data = { id: ID, t: "attention" };

  it("focuses a phone window and asks it to open /m/a/<id>", async () => {
    const sw = worker({ windows: ["http://localhost:47800/m/s/x"] });
    const closed = await sw.tap({ data });
    expect(closed).toHaveBeenCalled();
    expect(sw.focused).toEqual(["http://localhost:47800/m/s/x"]);
    expect(sw.posted).toEqual([
      { client: "http://localhost:47800/m/s/x", message: { type: "open", path: `/m/a/${ID}` } },
    ]);
    expect(sw.openedWindows).toEqual([]);
  });

  it("opens /m/a/<id> when no phone window is open (a desktop window is not used)", async () => {
    const sw = worker({ windows: ["http://localhost:47800/sessions/x"] });
    await sw.tap({ data });
    expect(sw.openedWindows).toEqual([`/m/a/${ID}`]);
    expect(sw.posted).toEqual([]);
  });

  it("opens /attention/<id> on a device that turned alerts on from the desktop layout", async () => {
    const sw = worker({ alerts: "desktop", windows: ["http://localhost:47800/"] });
    await sw.tap({ data });
    expect(sw.posted).toEqual([
      { client: "http://localhost:47800/", message: { type: "open", path: `/attention/${ID}` } },
    ]);
    const none = worker({ alerts: "desktop" });
    await none.tap({ data });
    expect(none.openedWindows).toEqual([`/attention/${ID}`]);
  });

  it("falls back to the phone path when the device record cannot be read", async () => {
    const sw = worker({ noDb: true });
    await sw.tap({ data });
    expect(sw.openedWindows).toEqual([`/m/a/${ID}`]);
  });

  it("opens the entry's start page for a malformed push and for a test alert", async () => {
    const phone = worker();
    await phone.tap({ data: { id: null, t: "attention" } });
    await phone.tap({ data: { id: "tst_abc", t: "test" } });
    expect(phone.openedWindows).toEqual(["/m/", "/m/"]);
    const desktop = worker({ alerts: "desktop" });
    await desktop.tap({ data: { id: null, t: "attention" } });
    expect(desktop.openedWindows).toEqual(["/"]);
  });

  it("keeps the desktop notification path of the page (E03) and refuses foreign paths", async () => {
    const sw = worker({ windows: ["http://localhost:47800/sessions/x"] });
    await sw.tap({ data: { path: `/attention/${ID}` } });
    expect(sw.posted).toHaveLength(1);
    const evil = worker({ windows: ["http://localhost:47800/"] });
    const closed = await evil.tap({ data: { path: "https://evil.example/" } });
    expect(closed).toHaveBeenCalled();
    expect(evil.posted).toEqual([]);
    expect(evil.openedWindows).toEqual([]);
  });
});

describe("a window of the user's own interface (FB-106)", () => {
  it("is not asked to open a request: the standard page opens beside it", async () => {
    const sw = worker({ alerts: "desktop", windows: ["http://localhost:47800/own/"] });
    await sw.tap({ data: { id: ID, t: "attention" } });
    expect(sw.posted).toEqual([]);
    expect(sw.openedWindows).toEqual([`/attention/${ID}`]);
  });
});

describe("sw.js", () => {
  it("imports the push module and no longer carries the handlers itself", () => {
    expect(swSource).toContain('importScripts("/sw-push.js")');
    expect(swSource).not.toContain("notificationclick");
    expect(swSource).not.toContain('"push"');
  });
});
