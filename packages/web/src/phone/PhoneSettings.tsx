import type { Device } from "@agent-hub/contract";
import { useCallback, useEffect, useState } from "react";
import { listDevices, revokeDevice } from "../api/devices.ts";
import { events, useSession } from "../app-state.ts";
import { session } from "../auth/session.ts";
import { AlertsSwitch } from "../components/AlertsSwitch.tsx";
import { t } from "../i18n/uk.ts";
import { DevicesList } from "../pages/SettingsPage.tsx";
import { writeLayout } from "./layout.ts";
import { useLink } from "./link-health.ts";

/** Launch, history, artifacts, metrics, pairing and projects live in the desktop layout. */
export function DesktopLinks() {
  return (
    <>
      <h3>{t("phone.desktopHeading")}</h3>
      <p>
        <a className="phone-link" href="/" onClick={() => writeLayout("desktop")}>
          {t("phone.openDesktop")}
        </a>
        {t("phone.openDesktopAfter")}
      </p>
      <p>
        <a className="phone-link" href="/settings" onClick={() => writeLayout("desktop")}>
          {t("phone.openDesktopSettings")}
        </a>
        {t("phone.openDesktopSettingsAfter")}
      </p>
    </>
  );
}

/** Settings tab: this device, the paired devices, the link state and links to the desktop layout. */
export function PhoneSettings() {
  const state = useSession();
  const link = useLink();
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(() => {
    session
      .authed((token) => listDevices(token))
      .then((items) => {
        setDevices(items);
        setError(null);
      })
      .catch(() => setError(t("phone.devicesFailed")));
  }, []);

  useEffect(() => {
    reload();
    return events.onEvent((event) => {
      if (
        event.type === "device.paired" ||
        event.type === "device.revoked" ||
        event.type === "device.updated"
      ) {
        reload();
      }
    });
  }, [reload]);

  async function revoke(device: Device) {
    const confirmText = device.current
      ? t("phone.revokeConfirm", { name: device.name })
      : t("phone.revokeConfirmOther", { name: device.name });
    if (!window.confirm(confirmText)) return;
    try {
      await session.authed((token) => revokeDevice(token, device.deviceId));
      if (device.current) {
        await session.forget();
        return;
      }
      reload();
    } catch {
      setError(t("phone.revokeFailed"));
    }
  }

  return (
    <section>
      <h2>{t("phone.settingsHeading")}</h2>
      <p>
        {t("phone.thisDevice")}
        <strong>{state.status === "ready" ? state.device.name : t("phone.notSignedIn")}</strong>
      </p>
      <p className={link.live ? "muted" : "error"}>
        {link.live ? t("phone.linkLive") : (link.banner ?? t("phone.linkDown"))}
      </p>
      <AlertsSwitch />
      <h3>{t("settings.devices")}</h3>
      {error && <p className="error">{error}</p>}
      {devices === null && !error && <p className="muted">{t("common.loading")}</p>}
      {devices && <DevicesList devices={devices} onRevoke={revoke} />}
      <DesktopLinks />
    </section>
  );
}
