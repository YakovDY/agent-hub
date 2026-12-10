import {
  type AttentionSummary,
  DEFAULT_HEALTH,
  type EventEnvelope,
  EventTypes,
  type Snapshot,
} from "@agent-hub/contract";
import { describe, expect, it, vi } from "vitest";
import swSource from "../../public/sw-push.js?raw";
import { t } from "../i18n/uk.ts";
import { attentionPath } from "../router.ts";
import { RosterStore } from "../state/roster.ts";
import { tick } from "../testing/fake-socket.ts";
import {
  APP_TITLE,
  DesktopNotifier,
  type DesktopNotifierDeps,
  type FallbackNotification,
  NOTIFICATION_TITLE,
  type NotificationRegistration,
  openPathOf,
  SEEN_MAX,
  syncBadge,
} from "./desktop.ts";

const T = "2026-12-01T10:00:00.000Z";
const EPOCH = "ep_01J9Z3K5V7X8Y9Z0A1B2C3D4E5";
const ID = "att_01J9Z3K5V7X8Y9Z0A1B2C3D4E5";
const ID2 = "att_01J9Z3K5V7X8Y9Z0A1B2C3D4E6";

function summary(id = ID, extra: Partial<AttentionSummary> = {}): AttentionSummary {
  return {
    id,
    sessionId: "11111111-1111-4111-8111-111111111111",
    projectId: "prj_1",
    agentId: null,
    kind: "permission",
    toolName: "Bash",
    toolUseId: "toolu_1",
    state: "open",
    channel: "host",
    answerable: true,
    answerAt: null,
    openedAt: T,
    resolvedAt: null,
    resolvedBy: null,
    decision: null,
    deviceName: null,
    ...extra,
  };
}

let seq = 0;
function event(type: string, attention: AttentionSummary): EventEnvelope {
  seq += 1;
  return { epoch: EPOCH, seq, type, at: T, data: { attention } };
}
const opened = (a = summary()) => event(EventTypes.attentionOpened, a);
const resolved = (a = summary()) =>
  event(EventTypes.attentionResolved, { ...a, state: "answered_in_hub", resolvedAt: T });

interface Shown {
  title: string;
  options: NotificationOptions;
  closed: boolean;
}

/** A mocked browser: service worker registration, `Notification`, focus, opt-in, badge. */
function fakeBrowser(
  options: {
    enabled?: boolean;
    permission?: NotificationPermission | null;
    focused?: boolean;
    sw?: boolean;
    showFails?: boolean;
  } = {},
) {
  const state = {
    enabled: options.enabled ?? true,
    permission: options.permission === undefined ? "granted" : options.permission,
    focused: options.focused ?? false,
  };
  const shown: Shown[] = [];
  const registration: NotificationRegistration = {
    showNotification: vi.fn(async (title: string, opts: NotificationOptions = {}) => {
      if (options.showFails) throw new TypeError("no active service worker");
      shown.push({ title, options: opts, closed: false });
    }),
    getNotifications: vi.fn(async (filter?: { tag?: string }) =>
      shown
        .filter((n) => !n.closed && (filter?.tag === undefined || n.options.tag === filter.tag))
        .map((n) => ({
          close: () => {
            n.closed = true;
          },
        })),
    ),
  };
  const fallback: Array<Shown & { notification: FallbackNotification }> = [];
  class FakeNotification implements FallbackNotification {
    onclick: ((event: Event) => unknown) | null = null;
    entry: Shown & { notification: FallbackNotification };
    constructor(title: string, opts: NotificationOptions = {}) {
      this.entry = { title, options: opts, closed: false, notification: this };
      fallback.push(this.entry);
    }
    close() {
      this.entry.closed = true;
    }
  }
  const opened: string[] = [];
  const deps: DesktopNotifierDeps = {
    enabled: () => state.enabled,
    permission: () => state.permission,
    focused: () => state.focused,
    registration: async () => (options.sw === false ? null : registration),
    projectName: (projectId) => (projectId === "prj_1" ? "agent-hub" : null),
    NotificationCtor: options.permission === null ? null : FakeNotification,
    open: (path) => opened.push(path),
  };
  const badge = {
    set: vi.fn(async (_count: number) => {}),
    clear: vi.fn(async () => {}),
    title: APP_TITLE,
  };
  return {
    state,
    shown,
    fallback,
    opened,
    registration,
    deps,
    notifier: new DesktopNotifier(deps),
    badge,
    badgeDeps: {
      setAppBadge: badge.set,
      clearAppBadge: badge.clear,
      setTitle: (title: string) => {
        badge.title = title;
      },
    },
  };
}

describe("desktop notifications (E03 AD-57)", () => {
  it("shows one content-free notification per opened request while unfocused (criterion 2)", async () => {
    const b = fakeBrowser();
    await b.notifier.handle(opened());
    expect(b.shown).toEqual([
      {
        title: NOTIFICATION_TITLE,
        options: {
          body: `agent-hub · ${t("notify.kind.permission")}`,
          tag: ID,
          data: { path: attentionPath(ID) },
          requireInteraction: false,
        },
        closed: false,
      },
    ]);
    const text = JSON.stringify(b.shown);
    for (const secret of ["Bash", "toolu_1", "11111111"]) expect(text).not.toContain(secret);
  });

  it("shows nothing while the core reports push on for this device, and follows it back off (E06)", async () => {
    const b = fakeBrowser();
    let covered = true;
    const notifier = new DesktopNotifier({ ...b.deps, pushCovered: () => covered });
    await notifier.handle(opened(summary(ID)));
    expect(b.shown).toEqual([]);
    covered = false; // the core dropped the subscription: in-page alerts work again
    await notifier.handle(opened(summary(ID2)));
    expect(b.shown.map((n) => n.options.tag)).toEqual([ID2]);
  });

  it("shows nothing for a request of an inactive project (FB-18)", async () => {
    const b = fakeBrowser();
    const notifier = new DesktopNotifier({ ...b.deps, projectActive: (id) => id !== "prj_1" });
    await notifier.handle(opened(summary(ID)));
    await notifier.handle(opened(summary(ID2, { projectId: "prj_2" })));
    expect(b.shown.map((n) => n.options.tag)).toEqual([ID2]);
  });

  it("names the kind (question, other kinds as request) and an unknown project", async () => {
    const b = fakeBrowser();
    await b.notifier.handle(opened(summary(ID, { kind: "question" })));
    await b.notifier.handle(opened(summary(ID2, { projectId: "prj_gone" })));
    expect(b.shown.map((n) => n.options.body)).toEqual([
      `agent-hub · ${t("notify.kind.question")}`,
      `${t("notify.project")} · ${t("notify.kind.permission")}`,
    ]);
  });

  it("shows nothing while focused, when off, or without permission (criteria 4, 5)", async () => {
    const focused = fakeBrowser({ focused: true });
    await focused.notifier.handle(opened());
    const off = fakeBrowser({ enabled: false });
    await off.notifier.handle(opened());
    const denied = fakeBrowser({ permission: "denied" });
    await denied.notifier.handle(opened());
    const asked = fakeBrowser({ permission: "default" });
    await asked.notifier.handle(opened());
    for (const b of [focused, off, denied, asked]) {
      expect(b.registration.showNotification).not.toHaveBeenCalled();
      expect(b.fallback).toEqual([]);
    }
  });

  it("turned off with a request open: the next request shows nothing (criterion 4)", async () => {
    const b = fakeBrowser();
    await b.notifier.handle(opened());
    expect(b.shown).toHaveLength(1);
    b.state.enabled = false;
    await b.notifier.handle(opened(summary(ID2)));
    expect(b.shown).toHaveLength(1);
  });

  it("shows no second notification for a replayed attention.opened", async () => {
    const b = fakeBrowser();
    await b.notifier.handle(opened());
    await b.notifier.handle(opened());
    expect(b.registration.showNotification).toHaveBeenCalledTimes(1);
  });

  it("remembers at most SEEN_MAX ids, dropping the oldest", async () => {
    const b = fakeBrowser({ focused: true });
    const id = (n: number) => `att_01J9Z3K5V7X8Y9Z0A1B2${n.toString().padStart(6, "0")}`;
    for (let n = 0; n <= SEEN_MAX; n += 1) await b.notifier.handle(opened(summary(id(n))));
    b.state.focused = false;
    await b.notifier.handle(opened(summary(id(SEEN_MAX))));
    expect(b.shown).toHaveLength(0);
    await b.notifier.handle(opened(summary(id(0))));
    expect(b.shown).toHaveLength(1);
  });

  it("closes the notification with the request's tag on attention.resolved (criterion 5)", async () => {
    const b = fakeBrowser();
    await b.notifier.handle(opened());
    await b.notifier.handle(opened(summary(ID2)));
    await b.notifier.handle(resolved());
    expect(b.registration.getNotifications).toHaveBeenCalledWith({ tag: ID });
    expect(b.shown.map((n) => [n.options.tag, n.closed])).toEqual([
      [ID, true],
      [ID2, false],
    ]);
  });

  it("a resolve right after its open (not awaited) still closes it: SW and fallback", async () => {
    const sw = fakeBrowser();
    const swDone = [sw.notifier.handle(opened()), sw.notifier.handle(resolved())];
    await Promise.all(swDone);
    expect(sw.shown.map((n) => [n.options.tag, n.closed])).toEqual([[ID, true]]);

    const page = fakeBrowser({ sw: false });
    const pageDone = [page.notifier.handle(opened()), page.notifier.handle(resolved())];
    await Promise.all(pageDone);
    expect(page.fallback.map((n) => [n.options.tag, n.closed])).toEqual([[ID, true]]);
  });

  it("reads an async opt-in per notification; a rejection counts as off", async () => {
    const b = fakeBrowser();
    let stored: boolean | Error = true;
    const notifier = new DesktopNotifier({
      ...b.deps,
      enabled: async () => {
        if (stored instanceof Error) throw stored;
        return stored;
      },
    });
    await notifier.handle(opened());
    stored = false;
    await notifier.handle(opened(summary(ID2)));
    stored = new Error("IndexedDB unavailable");
    await expect(
      notifier.handle(opened(summary("att_01J9Z3K5V7X8Y9Z0A1B2C3D4E7"))),
    ).resolves.toBeUndefined();
    expect(b.shown.map((n) => n.options.tag)).toEqual([ID]);
  });

  it("falls back to new Notification without a service worker: same payload, close, click", async () => {
    for (const b of [fakeBrowser({ sw: false }), fakeBrowser({ showFails: true })]) {
      await b.notifier.handle(opened());
      await b.notifier.handle(opened(summary(ID2)));
      expect(b.fallback.map(({ title, options }) => ({ title, options }))).toEqual([
        {
          title: NOTIFICATION_TITLE,
          options: {
            body: `agent-hub · ${t("notify.kind.permission")}`,
            tag: ID,
            data: { path: attentionPath(ID) },
            requireInteraction: false,
          },
        },
        expect.objectContaining({ title: NOTIFICATION_TITLE }),
      ]);
      await b.notifier.handle(resolved());
      expect(b.fallback.map((n) => n.closed)).toEqual([true, false]);
      b.fallback[1]?.notification.onclick?.(new Event("click"));
      expect(b.fallback[1]?.closed).toBe(true);
      expect(b.opened).toEqual([attentionPath(ID2)]);
    }
  });

  it("without any Notification API nothing is shown and nothing throws", async () => {
    const b = fakeBrowser({ permission: null, sw: false });
    await expect(b.notifier.handle(opened())).resolves.toBeUndefined();
    await expect(b.notifier.handle(resolved())).resolves.toBeUndefined();
    expect(b.fallback).toEqual([]);
  });

  it("ignores other events and malformed attention data", async () => {
    const b = fakeBrowser();
    await b.notifier.handle({ epoch: EPOCH, seq: 99, type: "session.updated", at: T, data: {} });
    await b.notifier.handle({
      epoch: EPOCH,
      seq: 100,
      type: EventTypes.attentionOpened,
      at: T,
      data: { attention: { id: "nope" } },
    });
    expect(b.shown).toEqual([]);
  });

  it("raises nothing for requests in the snapshot, only for attention.opened events", async () => {
    const b = fakeBrowser();
    const socket = {
      listeners: new Set<(event: EventEnvelope) => void>(),
      start() {},
      stop() {},
      onEvent(listener: (event: EventEnvelope) => void) {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
      },
      onControl: () => () => {},
      getStatus: () => "live" as const,
      getAttempt: () => 0,
      subscribeStatus: () => () => {},
    };
    const snap = {
      epoch: EPOCH,
      seq: 10,
      projects: [],
      sessions: [],
      health: DEFAULT_HEALTH,
      core: { startedAt: T },
      attention: [summary()],
    } as unknown as Snapshot;
    const store = new RosterStore({ socket, loadSnapshot: async () => snap });
    socket.onEvent((e) => void b.notifier.handle(e));
    store.start();
    await tick();
    expect(store.getState().attention).toHaveLength(1);
    expect(b.shown).toEqual([]);
    for (const listener of socket.listeners) listener({ ...opened(summary(ID2)), seq: 11 });
    await tick();
    expect(b.shown.map((n) => n.options.tag)).toEqual([ID2]);
    store.stop();
  });
});

describe("Dock badge and title (criterion 6)", () => {
  it("shows the open count 0 → 2 → 0 on the badge and in the title", () => {
    const b = fakeBrowser();
    syncBadge(0, b.badgeDeps);
    expect(b.badge.title).toBe("agent-hub");
    syncBadge(2, b.badgeDeps);
    expect(b.badge.set).toHaveBeenLastCalledWith(2);
    expect(b.badge.title).toBe("(2) agent-hub");
    syncBadge(0, b.badgeDeps);
    expect(b.badge.clear).toHaveBeenCalledTimes(2);
    expect(b.badge.title).toBe("agent-hub");
  });

  it("without the API, or when it rejects or throws, only the title changes", async () => {
    let title = "";
    const setTitle = (t: string) => {
      title = t;
    };
    expect(() => syncBadge(3, { setTitle })).not.toThrow();
    expect(title).toBe("(3) agent-hub");
    const rejecting = {
      setAppBadge: async () => Promise.reject(new Error("not installed")),
      clearAppBadge: () => {
        throw new Error("sync refusal");
      },
      setTitle,
    };
    expect(() => syncBadge(1, rejecting)).not.toThrow();
    expect(() => syncBadge(0, rejecting)).not.toThrow();
    await tick();
    expect(title).toBe("agent-hub");
  });
});

describe("notification click (criterion 5)", () => {
  it("accepts only open messages for /attention/:id", () => {
    expect(openPathOf({ type: "open", path: attentionPath(ID) })).toBe(attentionPath(ID));
    expect(openPathOf({ type: "open", path: `/m/a/${ID}` })).toBe(`/m/a/${ID}`);
    expect(openPathOf({ type: "open", path: "/m/a/" })).toBeNull();
    expect(openPathOf({ type: "open", path: "/m/sessions" })).toBeNull();
    expect(openPathOf({ type: "open", path: "/" })).toBe("/");
    expect(openPathOf({ type: "open", path: "/m/" })).toBe("/m/");
    expect(openPathOf({ type: "open", path: "/settings" })).toBeNull();
    expect(openPathOf({ type: "open", path: "/attention" })).toBeNull();
    expect(openPathOf({ type: "other", path: attentionPath(ID) })).toBeNull();
    expect(openPathOf(null)).toBeNull();
    expect(openPathOf("open")).toBeNull();
  });

  /** Runs `public/sw-push.js` against a fake worker scope; returns its `notificationclick` handler. */
  function serviceWorker(windows: Array<{ url: string }>) {
    const handlers = new Map<string, (event: unknown) => void>();
    const posted: Array<{ client: string; message: unknown }> = [];
    const focusedClients: string[] = [];
    const openedWindows: string[] = [];
    interface FakeClient {
      url: string;
      focus(): Promise<FakeClient | undefined>;
      postMessage(message: unknown): void;
    }
    const clients: FakeClient[] = windows.map((w) => ({
      url: w.url,
      focus: vi.fn(async () => {
        focusedClients.push(w.url);
        return clients.find((c) => c.url === w.url);
      }),
      postMessage: (message: unknown) => {
        posted.push({ client: w.url, message });
      },
    }));
    const scope = {
      location: { origin: "http://localhost:47800" },
      addEventListener: (type: string, handler: (event: unknown) => void) =>
        handlers.set(type, handler),
      clients: {
        matchAll: vi.fn(async () => clients),
        openWindow: vi.fn(async (path: string) => {
          openedWindows.push(path);
        }),
      },
    };
    new Function("self", swSource)(scope);
    const click = async (data: unknown) => {
      let waited: Promise<unknown> = Promise.resolve();
      const notification = { data, close: vi.fn() };
      handlers.get("notificationclick")?.({
        notification,
        waitUntil: (promise: Promise<unknown>) => {
          waited = promise;
        },
      });
      await waited;
      return notification;
    };
    return { click, posted, focusedClients, openedWindows, scope };
  }

  it("closes, focuses an app window and asks it to open the request", async () => {
    const sw = serviceWorker([
      { url: "https://elsewhere.example/" },
      { url: "http://localhost:47800/sessions/x" },
    ]);
    const notification = await sw.click({ path: attentionPath(ID) });
    expect(notification.close).toHaveBeenCalled();
    expect(sw.focusedClients).toEqual(["http://localhost:47800/sessions/x"]);
    expect(sw.posted).toEqual([
      {
        client: "http://localhost:47800/sessions/x",
        message: { type: "open", path: attentionPath(ID) },
      },
    ]);
    expect(sw.openedWindows).toEqual([]);
  });

  it("opens a new window on the request when no app window is open", async () => {
    const sw = serviceWorker([]);
    await sw.click({ path: attentionPath(ID) });
    expect(sw.openedWindows).toEqual([attentionPath(ID)]);
  });

  it("only closes a notification without an /attention/:id path", async () => {
    const sw = serviceWorker([{ url: "http://localhost:47800/" }]);
    const notification = await sw.click({ path: "https://evil.example/" });
    expect(notification.close).toHaveBeenCalled();
    expect(sw.posted).toEqual([]);
    expect(sw.openedWindows).toEqual([]);
    expect(sw.scope.clients.matchAll).not.toHaveBeenCalled();
  });
});
