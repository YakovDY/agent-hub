import type {
  Device,
  DeviceKind,
  FormFactor,
  Meta,
  PairingCode,
  PairingTarget,
} from "@agent-hub/contract";
import { deviceKindOf } from "@agent-hub/contract";
import QRCode from "qrcode";
import { useCallback, useEffect, useState } from "react";
import { ApiError, NetworkError } from "../api/client.ts";
import { createPairingCode, listDevices, revokeDevice } from "../api/devices.ts";
import { fetchMeta } from "../api/meta.ts";
import { events } from "../app-state.ts";
import { session } from "../auth/session.ts";
import { AlertsSwitch } from "../components/AlertsSwitch.tsx";
import {
  browserNotificationApi,
  type DesktopNotificationsView,
  desktopNotificationsView,
  type NotifySettingsDeps,
  setDesktopNotifications,
} from "../notify/settings.ts";
import { linkTo } from "../router.ts";
import { ProjectsSettings } from "./ProjectsSettings.tsx";

function failureText(error: unknown): string {
  if (error instanceof ApiError) return `The core refused this (${error.code}).`;
  if (error instanceof NetworkError) return "The core is not reachable.";
  return "Something went wrong.";
}

function formatTime(iso: string | null): string {
  return iso === null ? "never" : new Date(iso).toLocaleString();
}

const KIND_LABEL: Record<DeviceKind, string> = {
  desk: "desk",
  remote: "remote",
  phone: "phone",
};

/** The kind chip text of a device; devices from an older core (no `kind`) count as `desk`. */
export function deviceKindLabel(device: Device): string {
  const kind =
    device.kind ?? deviceKindOf(device.origin ?? "local", device.formFactor ?? "desktop");
  return KIND_LABEL[kind];
}

/** The paired devices, current marked, with their kind. */
export function DevicesList({
  devices,
  onRevoke,
}: {
  devices: readonly Device[];
  onRevoke: (device: Device) => void;
}) {
  return (
    <ul className="devices">
      {devices.map((device) => (
        <li key={device.deviceId} data-current={device.current}>
          <div>
            <strong>{device.name}</strong>
            <span className="chip" data-kind={deviceKindLabel(device)}>
              {deviceKindLabel(device)}
            </span>
            {device.current && <span className="chip">this device</span>}
            <div className="muted small">
              Paired {formatTime(device.createdAt)} · last seen {formatTime(device.lastSeenAt)}
            </div>
          </div>
          <button type="button" onClick={() => onRevoke(device)}>
            Revoke
          </button>
        </li>
      ))}
    </ul>
  );
}

/**
 * The pairing buttons: "Pair a device" for another browser on this Mac and, when the core has a
 * `remoteOrigin`, "Pair a phone or another computer" with a phone/computer choice (AD-72).
 */
export function PairButtons({
  remoteOrigin,
  onPair,
  disabled,
}: {
  remoteOrigin: string | null;
  onPair: (options: { target: PairingTarget; formFactor: FormFactor }) => void;
  disabled: boolean;
}) {
  const [choosing, setChoosing] = useState(false);
  return (
    <div className="pair-buttons">
      <button
        type="button"
        onClick={() => onPair({ target: "local", formFactor: "desktop" })}
        disabled={disabled}
      >
        Pair a device
      </button>
      {remoteOrigin !== null && (
        <>
          <button type="button" onClick={() => setChoosing(true)} disabled={disabled}>
            Pair a phone or another computer
          </button>
          {choosing && (
            <fieldset className="pair-choice">
              <legend className="visually-hidden">Device type</legend>
              <button
                type="button"
                onClick={() => {
                  setChoosing(false);
                  onPair({ target: "remote", formFactor: "phone" });
                }}
                disabled={disabled}
              >
                Phone
              </button>
              <button
                type="button"
                onClick={() => {
                  setChoosing(false);
                  onPair({ target: "remote", formFactor: "desktop" });
                }}
                disabled={disabled}
              >
                Computer
              </button>
            </fieldset>
          )}
        </>
      )}
    </div>
  );
}

function PairDialog({
  onClose,
  target,
  formFactor,
}: {
  onClose: () => void;
  target: PairingTarget;
  formFactor: FormFactor;
}) {
  const [code, setCode] = useState<PairingCode | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    session
      .authed((token) => createPairingCode(token, { target, formFactor }))
      .then(async (created) => {
        if (cancelled) return;
        setCode(created);
        const svg = await QRCode.toString(created.url, { type: "svg", margin: 1 });
        if (!cancelled) setQr(`data:image/svg+xml;utf8,${encodeURIComponent(svg)}`);
      })
      .catch((failure) => {
        if (!cancelled) setError(failureText(failure));
      });
    return () => {
      cancelled = true;
    };
  }, [target, formFactor]);

  return (
    <div className="dialog" role="dialog" aria-label="Pair a device">
      <h3>Pair a device</h3>
      {error && <p className="error">{error}</p>}
      {!code && !error && <p className="muted">Creating a code…</p>}
      {code && (
        <>
          <p>
            Code <strong className="code">{code.code}</strong>, valid until{" "}
            {new Date(code.expiresAt).toLocaleTimeString()}.
          </p>
          <p className="url">{code.url}</p>
          {qr && <img className="qr" src={qr} alt={`QR code for ${code.url}`} />}
        </>
      )}
      <button type="button" onClick={onClose}>
        Close
      </button>
    </div>
  );
}

/** The "Desktop notifications" toggle of this device (E03 AD-57). */
export function DesktopNotificationsToggle({ deps }: { deps: NotifySettingsDeps }) {
  const [view, setView] = useState<DesktopNotificationsView>(() => desktopNotificationsView(deps));
  const [busy, setBusy] = useState(false);

  function toggle(on: boolean) {
    setBusy(true);
    // Called in the click handler: the permission request needs the user's click.
    void setDesktopNotifications(on, deps)
      .then(setView)
      .finally(() => setBusy(false));
  }

  return (
    <>
      <h2>Desktop notifications</h2>
      <label className="notify-toggle">
        <input
          type="checkbox"
          checked={view.on}
          disabled={!view.supported || busy}
          onChange={(event) => toggle(event.currentTarget.checked)}
        />
        Desktop notifications on this device when an agent needs you
      </label>
      {view.note && <p className="muted small">{view.note}</p>}
    </>
  );
}

/**
 * `/settings`: projects (register, rename, recolour, remove), paired devices (current
 * marked), "Pair a device", revoke, this device's desktop notifications, core versions.
 */
export function SettingsPage() {
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pairing, setPairing] = useState<{
    target: PairingTarget;
    formFactor: FormFactor;
  } | null>(null);

  const reload = useCallback(() => {
    session
      .authed((token) => listDevices(token))
      .then((items) => {
        setDevices(items);
        setError(null);
      })
      .catch((failure) => setError(failureText(failure)));
  }, []);

  useEffect(() => {
    reload();
    fetchMeta()
      .then(setMeta)
      .catch(() => setMeta(null));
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
    const self = device.current ? " This browser will need to pair again." : "";
    if (!window.confirm(`Revoke "${device.name}"?${self}`)) return;
    try {
      await session.authed((token) => revokeDevice(token, device.deviceId));
      if (device.current) {
        await session.forget();
        return;
      }
      reload();
    } catch (failure) {
      setError(failureText(failure));
    }
  }

  return (
    <section>
      <p>
        <a href="/" onClick={linkTo("/")}>
          ← Back
        </a>
      </p>
      <ProjectsSettings />
      <h2>Devices</h2>
      {error && <p className="error">{error}</p>}
      {devices === null && !error && <p className="muted">Loading…</p>}
      {devices && <DevicesList devices={devices} onRevoke={revoke} />}
      <PairButtons
        remoteOrigin={meta?.remoteOrigin ?? null}
        onPair={setPairing}
        disabled={pairing !== null}
      />
      {pairing && (
        <PairDialog
          target={pairing.target}
          formFactor={pairing.formFactor}
          onClose={() => setPairing(null)}
        />
      )}
      <DesktopNotificationsToggle deps={{ session, notification: browserNotificationApi() }} />
      <AlertsSwitch level={2} />
      <h2>Core</h2>
      <p className="muted">
        {meta ? `core ${meta.coreVersion} · API v${meta.apiVersion}` : "Core version unavailable."}
      </p>
    </section>
  );
}
