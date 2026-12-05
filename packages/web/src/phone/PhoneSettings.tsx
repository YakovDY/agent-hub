import type { Device } from "@agent-hub/contract";
import { useCallback, useEffect, useState } from "react";
import { listDevices, revokeDevice } from "../api/devices.ts";
import { events, useSession } from "../app-state.ts";
import { session } from "../auth/session.ts";
import { AlertsSwitch } from "../components/AlertsSwitch.tsx";
import { DevicesList } from "../pages/SettingsPage.tsx";
import { useLink } from "./link-health.ts";

/** Launch, history, artifacts, metrics, pairing and projects live in the desktop layout. */
export function DesktopLinks() {
  return (
    <>
      <h3>Desktop layout</h3>
      <p>
        <a className="phone-link" href="/">
          Open the desktop layout
        </a>{" "}
        for launch, history, artifacts and metrics.
      </p>
      <p>
        <a className="phone-link" href="/settings">
          Open desktop settings
        </a>{" "}
        for pairing and projects.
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
      .catch(() => setError("The devices could not be loaded."));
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
    const self = device.current ? " This phone will need to pair again." : "";
    if (!window.confirm(`Revoke "${device.name}"?${self}`)) return;
    try {
      await session.authed((token) => revokeDevice(token, device.deviceId));
      if (device.current) {
        await session.forget();
        return;
      }
      reload();
    } catch {
      setError("The device could not be revoked.");
    }
  }

  return (
    <section>
      <h2>Settings</h2>
      <p>
        This device:{" "}
        <strong>{state.status === "ready" ? state.device.name : "not signed in"}</strong>
      </p>
      <p className={link.live ? "muted" : "error"}>
        {link.live ? "Link to the hub: live" : (link.banner ?? "Link to the hub: not live")}
      </p>
      <AlertsSwitch />
      <h3>Devices</h3>
      {error && <p className="error">{error}</p>}
      {devices === null && !error && <p className="muted">Loading…</p>}
      {devices && <DevicesList devices={devices} onRevoke={revoke} />}
      <DesktopLinks />
    </section>
  );
}
