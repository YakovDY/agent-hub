import { readEventData } from "@agent-hub/client/internal";
import { AttentionEventData, type EventEnvelope, EventTypes } from "@agent-hub/contract";
import { t } from "../i18n/uk.ts";
import { attentionPath, parseAttentionPath } from "../router.ts";

/**
 * Desktop notifications and the Dock badge of the Mac interface (E03 AD-57). A content-free
 * notification per `attention.opened` while the window is not focused and the device opted
 * in: the project name and the request kind only, never a tool name or input, question text,
 * session title or command (C5, AD-19). Every browser API is injected and may be missing; a
 * missing one costs only its feature.
 */

export const NOTIFICATION_TITLE = t("notify.title");
/** The document title without open requests. */
export const APP_TITLE = t("app.title");
/** Request ids remembered so a replayed `attention.opened` shows no second notification. */
export const SEEN_MAX = 500;

/** What the notifier needs of a shown notification. */
export interface ShownNotification {
  close(): void;
}

/** The part of `ServiceWorkerRegistration` the notifier uses. */
export interface NotificationRegistration {
  showNotification(title: string, options?: NotificationOptions): Promise<void>;
  getNotifications(filter?: { tag?: string }): Promise<readonly ShownNotification[]>;
}

/** The page's own `Notification` (the fallback without a service worker, e.g. in dev). */
export interface FallbackNotification extends ShownNotification {
  onclick: ((event: Event) => unknown) | null;
}
export type NotificationCtor = new (
  title: string,
  options?: NotificationOptions,
) => FallbackNotification;

export interface DesktopNotifierDeps {
  /**
   * The device opted in (`notify` of its IndexedDB record), read per notification so a choice
   * made in another window applies here too. A rejection counts as off.
   */
  enabled: () => boolean | Promise<boolean>;
  /** `Notification.permission`, null without the API. */
  permission: () => NotificationPermission | null;
  /** `document.hasFocus()`. */
  focused: () => boolean;
  /** The service worker registration, null without one. */
  registration: () => Promise<NotificationRegistration | null>;
  /**
   * The core holds a push subscription for this device (`Device.push` is `on`): the push is its
   * alert, so the page shows none (E06 AD-74). Follows the core, not the browser: a browser
   * keeps its subscription after the core has dropped it.
   */
  pushCovered?: () => boolean;
  /** The project's name, null when the roster does not know it. */
  projectName: (projectId: string) => string | null;
  /** FB-18: false for a known inactive project, whose requests raise no notification. */
  projectActive?: (projectId: string) => boolean;
  /** The fallback constructor; null or absent without the API. */
  NotificationCtor?: NotificationCtor | null;
  /** A fallback notification was clicked: focus the window and open `path`. */
  open?: (path: string) => void;
}

/** The notification of one opened request: project name and kind, nothing else (C5). */
export function notificationFor(summary: {
  id: string;
  kind: string;
  projectName: string | null;
}): { title: string; options: NotificationOptions } {
  const kindText =
    summary.kind === "permission"
      ? t("notify.kind.permission")
      : summary.kind === "question"
        ? t("notify.kind.question")
        : t("notify.kind.request");
  return {
    title: NOTIFICATION_TITLE,
    options: {
      body: `${summary.projectName ?? t("notify.project")} · ${kindText}`,
      tag: summary.id,
      data: { path: attentionPath(summary.id) },
      requireInteraction: false,
    },
  };
}

/**
 * Shows a notification per `attention.opened` (only from events, never from the snapshot) and
 * closes it on `attention.resolved`. One per `att_` id: a replayed event shows nothing.
 */
export class DesktopNotifier {
  private readonly seen = new Set<string>();
  /** Fallback notifications by request id (service worker ones are found by tag). */
  private readonly fallback = new Map<string, FallbackNotification>();
  private readonly deps: DesktopNotifierDeps;
  /** Events are handled one after another: a resolve never overtakes its own open. */
  private queue: Promise<void> = Promise.resolve();

  constructor(deps: DesktopNotifierDeps) {
    this.deps = deps;
  }

  /**
   * Handles one event after the ones before it; resolves when its notification is shown or
   * closed. Never rejects.
   */
  handle(event: EventEnvelope): Promise<void> {
    const run = this.queue.then(() => this.process(event)).catch(() => {});
    this.queue = run;
    return run;
  }

  private async process(event: EventEnvelope): Promise<void> {
    if (event.type === EventTypes.attentionOpened) await this.opened(event);
    else if (event.type === EventTypes.attentionResolved) await this.resolved(event);
  }

  private remember(id: string): boolean {
    if (this.seen.has(id)) return false;
    this.seen.add(id);
    if (this.seen.size > SEEN_MAX) {
      const oldest = this.seen.values().next().value;
      if (oldest !== undefined) this.seen.delete(oldest);
    }
    return true;
  }

  private async opened(event: EventEnvelope): Promise<void> {
    const data = readEventData(AttentionEventData, event.data);
    if (!data) return;
    const { attention } = data;
    if (!this.remember(attention.id)) return;
    if (this.deps.projectActive?.(attention.projectId) === false) return;
    if (!(await this.allowed())) return;
    const { title, options } = notificationFor({
      id: attention.id,
      kind: attention.kind,
      projectName: this.deps.projectName(attention.projectId),
    });
    try {
      const registration = await this.deps.registration();
      if (registration) {
        await registration.showNotification(title, options);
        return;
      }
    } catch {
      // No active service worker (or it refused): the page's own notification below.
    }
    this.showFallback(attention.id, title, options);
  }

  private async allowed(): Promise<boolean> {
    try {
      if (this.deps.pushCovered?.() === true) return false;
      if (this.deps.permission() !== "granted" || this.deps.focused()) return false;
      return (await this.deps.enabled()) === true;
    } catch {
      return false;
    }
  }

  private showFallback(id: string, title: string, options: NotificationOptions): void {
    const Ctor = this.deps.NotificationCtor;
    if (!Ctor) return;
    try {
      const notification = new Ctor(title, options);
      const path = attentionPath(id);
      notification.onclick = () => {
        notification.close();
        this.fallback.delete(id);
        this.deps.open?.(path);
      };
      this.fallback.set(id, notification);
    } catch {
      // The browser refused the notification: nothing to show.
    }
  }

  private async resolved(event: EventEnvelope): Promise<void> {
    const data = readEventData(AttentionEventData, event.data);
    if (!data) return;
    const { id } = data.attention;
    const own = this.fallback.get(id);
    if (own) {
      this.fallback.delete(id);
      try {
        own.close();
      } catch {
        // already gone
      }
    }
    try {
      const registration = await this.deps.registration();
      for (const shown of (await registration?.getNotifications({ tag: id })) ?? []) shown.close();
    } catch {
      // No registration or no notifications API: nothing to close.
    }
  }
}

export interface BadgeDeps {
  setAppBadge?: ((count: number) => Promise<void>) | null;
  clearAppBadge?: (() => Promise<void>) | null;
  setTitle: (title: string) => void;
}

function quietly(call: (() => Promise<void>) | undefined): void {
  if (!call) return;
  try {
    call().catch(() => {});
  } catch {
    // A synchronous refusal costs only the badge.
  }
}

/** The Dock badge and the document title from the open request count (AD-57). */
export function syncBadge(count: number, deps: BadgeDeps): void {
  const { setAppBadge, clearAppBadge } = deps;
  if (count > 0) quietly(setAppBadge ? () => setAppBadge(count) : undefined);
  else quietly(clearAppBadge ? () => clearAppBadge() : undefined);
  deps.setTitle(count > 0 ? `(${count}) ${APP_TITLE}` : APP_TITLE);
}

/** The badge APIs of this browser (feature-detected) and its document title. */
export function browserBadgeDeps(): BadgeDeps {
  const nav = typeof navigator === "undefined" ? undefined : navigator;
  return {
    setAppBadge: typeof nav?.setAppBadge === "function" ? (count) => nav.setAppBadge(count) : null,
    clearAppBadge: typeof nav?.clearAppBadge === "function" ? () => nav.clearAppBadge() : null,
    setTitle: (title) => {
      if (typeof document !== "undefined") document.title = title;
    },
  };
}

/** The `/attention/:id`, `/m/a/:id` or start-page path of a service worker `open` message, else null. */
export function openPathOf(message: unknown): string | null {
  if (typeof message !== "object" || message === null) return null;
  const { type, path } = message as { type?: unknown; path?: unknown };
  if (type !== "open" || typeof path !== "string") return null;
  if (parseAttentionPath(path)?.attentionId) return path;
  if (path === "/" || path === "/m/") return path; // start pages of a test or malformed alert
  return /^\/m\/a\/[^/]+$/.test(path) ? path : null;
}

/** The notifier's browser dependencies other than the device opt-in and project names. */
export function browserNotifierDeps(
  deps: Pick<
    DesktopNotifierDeps,
    "enabled" | "projectName" | "projectActive" | "open" | "pushCovered"
  >,
): DesktopNotifierDeps {
  const NotificationApi = typeof Notification === "undefined" ? null : Notification;
  return {
    ...deps,
    permission: () => NotificationApi?.permission ?? null,
    focused: () => typeof document !== "undefined" && document.hasFocus(),
    registration: async () => {
      if (typeof navigator === "undefined" || !navigator.serviceWorker) return null;
      return (await navigator.serviceWorker.getRegistration()) ?? null;
    },
    NotificationCtor: NotificationApi,
  };
}
