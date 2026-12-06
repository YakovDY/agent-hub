/**
 * The Settings toggle "Desktop notifications" (E03 AD-57): opt-in per device, kept as `notify`
 * in the device's IndexedDB record. Turning it on asks the browser for permission in the
 * click handler itself (a user gesture); only `granted` turns it on.
 */

import { t } from "../i18n/uk.ts";

/** What the toggle shows. */
export interface DesktopNotificationsView {
  /** The browser has the Notification API; without it the toggle is disabled. */
  supported: boolean;
  on: boolean;
  /** "Blocked by the browser", the missing-API note, or a failed save; null otherwise. */
  note: string | null;
}

export const BLOCKED_NOTE = t("notify.blocked");
export const UNSUPPORTED_NOTE = t("notify.desktop.unsupported");
export const SAVE_FAILED_NOTE = t("notify.desktop.saveFailed");

/** The part of the `Notification` API the toggle needs. */
export interface NotificationPermissionApi {
  readonly permission: NotificationPermission;
  requestPermission(): Promise<NotificationPermission>;
}

export interface NotifySettingsDeps {
  session: { notifyEnabled(): boolean; setNotify(on: boolean): Promise<void> };
  /** `Notification`, null without the API. */
  notification: NotificationPermissionApi | null;
}

/** The toggle as it stands: on only while opted in and still granted. */
export function desktopNotificationsView(deps: NotifySettingsDeps): DesktopNotificationsView {
  const api = deps.notification;
  if (!api) return { supported: false, on: false, note: UNSUPPORTED_NOTE };
  const optedIn = deps.session.notifyEnabled();
  if (!optedIn) return { supported: true, on: false, note: null };
  if (api.permission === "granted") return { supported: true, on: true, note: null };
  return { supported: true, on: false, note: BLOCKED_NOTE };
}

/**
 * Turns desktop notifications on or off for this device. On: `requestPermission()` first (call
 * this straight from the click handler), then saves `notify: true` only when granted. Off:
 * saves `notify: false`. A failed save leaves the setting as it was, with a note.
 */
export async function setDesktopNotifications(
  on: boolean,
  deps: NotifySettingsDeps,
): Promise<DesktopNotificationsView> {
  const api = deps.notification;
  if (!api) return { supported: false, on: false, note: UNSUPPORTED_NOTE };
  if (on) {
    let permission: NotificationPermission;
    try {
      permission = await api.requestPermission();
    } catch {
      permission = "denied";
    }
    if (permission !== "granted") return { supported: true, on: false, note: BLOCKED_NOTE };
  }
  try {
    await deps.session.setNotify(on);
  } catch {
    return { ...desktopNotificationsView(deps), note: SAVE_FAILED_NOTE };
  }
  return { supported: true, on, note: null };
}

/** This browser's `Notification`, null without it. */
export function browserNotificationApi(): NotificationPermissionApi | null {
  return typeof Notification === "undefined" ? null : Notification;
}
