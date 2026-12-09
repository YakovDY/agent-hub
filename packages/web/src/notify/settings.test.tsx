import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { t } from "../i18n/uk.ts";
import { DesktopNotificationsToggle } from "../pages/SettingsPage.tsx";
import {
  BLOCKED_NOTE,
  desktopNotificationsView,
  type NotifySettingsDeps,
  SAVE_FAILED_NOTE,
  setDesktopNotifications,
  UNSUPPORTED_NOTE,
} from "./settings.ts";

/** A device record's `notify` and a mocked `Notification` permission API. */
function setup(
  answer: NotificationPermission = "granted",
  initial = "default" as NotificationPermission,
) {
  const record = { notify: undefined as boolean | undefined, failSave: false };
  const notification = {
    permission: initial,
    requestPermission: vi.fn(async () => {
      notification.permission = answer;
      return answer;
    }),
  };
  const deps: NotifySettingsDeps = {
    session: {
      notifyEnabled: () => record.notify === true,
      setNotify: vi.fn(async (on: boolean) => {
        if (record.failSave) throw new Error("IndexedDB unavailable");
        record.notify = on;
      }),
    },
    notification,
  };
  return { record, notification, deps };
}

describe("Desktop notifications setting (criteria 1, 4)", () => {
  it("is off by default (no notify in the record)", () => {
    expect(desktopNotificationsView(setup().deps)).toEqual({
      supported: true,
      on: false,
      note: null,
    });
  });

  it("on: asks the browser for permission on the click, then keeps notify: true", async () => {
    const { record, notification, deps } = setup("granted");
    const pending = setDesktopNotifications(true, deps);
    // The permission request runs synchronously inside the click handler (user gesture).
    expect(notification.requestPermission).toHaveBeenCalledTimes(1);
    expect(deps.session.setNotify).not.toHaveBeenCalled();
    expect(await pending).toEqual({ supported: true, on: true, note: null });
    expect(record.notify).toBe(true);
    expect(desktopNotificationsView(deps).on).toBe(true);
  });

  it("denied or dismissed: stays off with 'Blocked by the browser'", async () => {
    for (const answer of ["denied", "default"] as const) {
      const { record, deps } = setup(answer);
      expect(await setDesktopNotifications(true, deps)).toEqual({
        supported: true,
        on: false,
        note: BLOCKED_NOTE,
      });
      expect(record.notify).toBeUndefined();
      expect(deps.session.setNotify).not.toHaveBeenCalled();
    }
  });

  it("a rejected permission request counts as blocked", async () => {
    const { deps, notification } = setup();
    notification.requestPermission.mockRejectedValueOnce(new Error("no gesture"));
    expect(await setDesktopNotifications(true, deps)).toMatchObject({
      on: false,
      note: BLOCKED_NOTE,
    });
  });

  it("off: keeps notify: false without asking the browser", async () => {
    const { record, notification, deps } = setup("granted", "granted");
    record.notify = true;
    expect(await setDesktopNotifications(false, deps)).toEqual({
      supported: true,
      on: false,
      note: null,
    });
    expect(record.notify).toBe(false);
    expect(notification.requestPermission).not.toHaveBeenCalled();
  });

  it("a failed save leaves the setting unchanged, with a note", async () => {
    const { record, deps } = setup("granted", "granted");
    record.notify = true;
    record.failSave = true;
    expect(await setDesktopNotifications(false, deps)).toEqual({
      supported: true,
      on: true,
      note: SAVE_FAILED_NOTE,
    });
    expect(record.notify).toBe(true);
  });

  it("opted in but the permission was revoked since: shown off and blocked", () => {
    const { record, deps } = setup("granted", "denied");
    record.notify = true;
    expect(desktopNotificationsView(deps)).toEqual({
      supported: true,
      on: false,
      note: BLOCKED_NOTE,
    });
  });

  it("without the Notification API the toggle is disabled with a note", async () => {
    const { deps } = setup();
    const none = { ...deps, notification: null };
    expect(desktopNotificationsView(none)).toEqual({
      supported: false,
      on: false,
      note: UNSUPPORTED_NOTE,
    });
    expect(await setDesktopNotifications(true, none)).toMatchObject({
      supported: false,
      on: false,
    });
    const html = renderToStaticMarkup(<DesktopNotificationsToggle deps={none} />);
    expect(html).toContain(t("settings.desktopNotifications"));
    expect(html).toMatch(
      /<button[^>]*role="switch"[^>]*disabled=""|<button[^>]*disabled=""[^>]*role="switch"/,
    );
    expect(html).toContain(UNSUPPORTED_NOTE);
  });

  it("renders the toggle checked once opted in and granted", () => {
    const { record, deps } = setup("granted", "granted");
    record.notify = true;
    const html = renderToStaticMarkup(<DesktopNotificationsToggle deps={deps} />);
    expect(html).toMatch(/<button[^>]*role="switch"[^>]*aria-checked="true"/);
    expect(html).not.toMatch(/<button[^>]*disabled=""/);
  });
});
