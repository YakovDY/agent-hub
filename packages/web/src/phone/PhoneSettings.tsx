import type { Device, DeviceRight } from "@agent-hub/contract";
import { useCallback, useEffect, useState } from "react";
import { listDevices, revokeDevice } from "../api/devices.ts";
import { setDeviceRights } from "../api/machines.ts";
import { fetchMeta } from "../api/meta.ts";
import { events, useSession } from "../app-state.ts";
import { session } from "../auth/session.ts";
import { AlertsSwitch } from "../components/AlertsSwitch.tsx";
import { AppearanceSettings } from "../components/AppearanceSettings.tsx";
import { DeviceNameCard } from "../components/DeviceNameCard.tsx";
import { MachinesCard } from "../components/MachinesCard.tsx";
import { SettingsCard } from "../components/SettingsCard.tsx";
import { UpdatesCard } from "../components/UpdatesCard.tsx";
import { t } from "../i18n/uk.ts";
import { ProjectsSettings } from "../pages/ProjectsSettings.tsx";
import { DevicePairing, DevicesList } from "../pages/SettingsPage.tsx";
import { knownRights } from "../state/machines.ts";
import { writeLayout } from "./layout.ts";
import { useLink } from "./link-health.ts";

/** Launch, history, artifacts, metrics and the meadow live in the desktop layout. */
export function DesktopLinks() {
  return (
    <>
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

/**
 * Settings tab: this device and the link state, the projects (FB-81, without the meadow's slime
 * shapes), the paired devices with pairing (FB-81) and links to the desktop layout.
 */
export function PhoneSettings() {
  const state = useSession();
  const link = useLink();
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [remoteOrigin, setRemoteOrigin] = useState<string | null>(null);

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
    fetchMeta()
      .then((meta) => setRemoteOrigin(meta.remoteOrigin ?? null))
      .catch(() => setRemoteOrigin(null));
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

  async function takeRight(device: Device, right: DeviceRight) {
    try {
      const rest = knownRights(device.rights).filter((one) => one !== right);
      await session.authed((token) => setDeviceRights(token, device.deviceId, rest));
      reload();
    } catch {
      setError(t("phone.devicesFailed"));
    }
  }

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
    <section className="settings-stack">
      <AppearanceSettings />
      <SettingsCard title={t("phone.settingsHeading")}>
        <p>
          {t("phone.thisDevice")}
          <strong>{state.status === "ready" ? state.device.name : t("phone.notSignedIn")}</strong>
        </p>
        <p className={link.live ? "muted" : "error"}>
          {link.live ? t("phone.linkLive") : (link.banner ?? t("phone.linkDown"))}
        </p>
        <AlertsSwitch />
      </SettingsCard>
      <ProjectsSettings shapes={false} />
      <DeviceNameCard />
      <MachinesCard />
      <SettingsCard title={t("settings.devices")}>
        {error && <p className="error">{error}</p>}
        {devices === null && !error && <p className="muted">{t("common.loading")}</p>}
        {devices && <DevicesList devices={devices} onRevoke={revoke} onTakeRight={takeRight} />}
        <DevicePairing remoteOrigin={remoteOrigin} />
      </SettingsCard>
      <UpdatesCard />
      <SettingsCard title={t("phone.desktopHeading")}>
        <DesktopLinks />
      </SettingsCard>
    </section>
  );
}
