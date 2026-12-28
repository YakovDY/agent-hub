import type {
  Device,
  DeviceKind,
  DeviceRight,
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
import { setDeviceRights } from "../api/machines.ts";
import { fetchMeta } from "../api/meta.ts";
import { events } from "../app-state.ts";
import { session } from "../auth/session.ts";
import { AlertsSwitch } from "../components/AlertsSwitch.tsx";
import { AppearanceSettings } from "../components/AppearanceSettings.tsx";
import { DeviceNameCard } from "../components/DeviceNameCard.tsx";
import { DropButton, type DropItem } from "../components/DropButton.tsx";
import { MachinesCard } from "../components/MachinesCard.tsx";
import { SettingsCard } from "../components/SettingsCard.tsx";
import { Toggle } from "../components/Toggle.tsx";
import { UpdatesCard } from "../components/UpdatesCard.tsx";
import { formatDateTime, formatTimeSeconds } from "../i18n/format.ts";
import { type PlainKey, t } from "../i18n/uk.ts";
import { meadowSettings } from "../meadow-settings/store.ts";
import {
  browserNotificationApi,
  type DesktopNotificationsView,
  desktopNotificationsView,
  type NotifySettingsDeps,
  setDesktopNotifications,
} from "../notify/settings.ts";
import { linkTo } from "../router.ts";
import { knownRights } from "../state/machines.ts";
import { MeadowSettings } from "./MeadowSettings.tsx";
import { ProjectsSettings } from "./ProjectsSettings.tsx";

function failureText(error: unknown): string {
  if (error instanceof ApiError) {
    return t("errors.withCode", { text: t("errors.coreRefused"), code: error.code });
  }
  if (error instanceof NetworkError) return t("errors.networkDown");
  return t("errors.generic");
}

function formatWhen(iso: string | null): string {
  return iso === null ? t("common.never") : formatDateTime(iso);
}

const KIND_LABEL = {
  desk: "settings.kind.desk",
  remote: "settings.kind.remote",
  phone: "settings.kind.phone",
} as const satisfies Record<DeviceKind, PlainKey>;

/** The kind of a device; devices from an older core (no `kind`) count as `desk`. */
export function deviceKind(device: Device): DeviceKind {
  return device.kind ?? deviceKindOf(device.origin ?? "local", device.formFactor ?? "desktop");
}

/** The kind chip text of a device. */
export function deviceKindLabel(device: Device): string {
  const kind = deviceKind(device);
  // A kind a newer core added.
  return t(Object.hasOwn(KIND_LABEL, kind) ? KIND_LABEL[kind] : "settings.kind.other");
}

const RIGHT_TEXT = {
  projects: { has: "settings.rights.projects", take: "settings.rights.takeProjects" },
  gateway: { has: "settings.rights.gateway", take: "settings.rights.takeGateway" },
} as const satisfies Record<DeviceRight, { has: PlainKey; take: PlainKey }>;

/** The row menu of a paired hub that was given a right (FB-104, FB-116): each taken back alone. */
export function deviceMenu(
  device: Device,
  onRevoke: (device: Device) => void,
  onTakeRight: (device: Device, right: DeviceRight) => void,
): DropItem[] {
  return [
    ...knownRights(device.rights).map((right) => ({
      label: t(RIGHT_TEXT[right].take),
      onClick: () => onTakeRight(device, right),
    })),
    { label: t("settings.revoke"), separatorBefore: true, onClick: () => onRevoke(device) },
  ];
}

/** The paired devices, current marked, with their kind. */
export function DevicesList({
  devices,
  onRevoke,
  onTakeRight,
}: {
  devices: readonly Device[];
  onRevoke: (device: Device) => void;
  /** FB-104: takes back one thing a paired hub was allowed beyond its role. */
  onTakeRight: (device: Device, right: DeviceRight) => void;
}) {
  return (
    <ul className="devices">
      {devices.map((device) => (
        <li key={device.deviceId} data-current={device.current}>
          <div>
            <strong>{device.name}</strong>
            <span className="chip" data-kind={deviceKind(device)}>
              {deviceKindLabel(device)}
            </span>
            {device.current && <span className="chip">{t("settings.thisDevice")}</span>}
            <div className="muted small">
              {t("settings.pairedLastSeen", {
                paired: formatWhen(device.createdAt),
                seen: formatWhen(device.lastSeenAt),
              })}
            </div>
            {knownRights(device.rights).map((right) => (
              <div key={right} className="small">
                {t(RIGHT_TEXT[right].has)}
              </div>
            ))}
          </div>
          {knownRights(device.rights).length > 0 ? (
            <DropButton
              className="row-menu"
              menuLabel={t("settings.deviceActions", { name: device.name })}
              items={deviceMenu(device, onRevoke, onTakeRight)}
            />
          ) : (
            <button type="button" onClick={() => onRevoke(device)}>
              {t("settings.revoke")}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * The pairing buttons: "Pair a device" for another browser on this Mac and, when the core has a
 * `remoteOrigin`, "Pair another device" for a phone or another computer (AD-72, FB-19). The
 * remote code carries no `formFactor`, so its link is `<remoteOrigin>/pair`; a phone that opens
 * it is moved to `/m/pair` by the web entry.
 */
export function PairButtons({
  remoteOrigin,
  onPair,
  disabled,
}: {
  remoteOrigin: string | null;
  onPair: (options: PairingRequest) => void;
  disabled: boolean;
}) {
  return (
    <div className="pair-buttons">
      <button
        type="button"
        onClick={() => onPair({ target: "local", formFactor: "desktop" })}
        disabled={disabled}
      >
        {t("settings.pairDevice")}
      </button>
      {remoteOrigin !== null && (
        <button type="button" onClick={() => onPair({ target: "remote" })} disabled={disabled}>
          {t("settings.pairAnother")}
        </button>
      )}
    </div>
  );
}

/** What a pairing button asks for; a remote code leaves `formFactor` to the device (FB-19). */
export type PairingRequest = { target: PairingTarget; formFactor?: FormFactor };

/**
 * The pair buttons and, once one is pressed, the code dialog under them; on the desktop
 * settings and the phone settings (FB-81).
 */
export function DevicePairing({ remoteOrigin }: { remoteOrigin: string | null }) {
  const [pairing, setPairing] = useState<PairingRequest | null>(null);
  return (
    <>
      <PairButtons remoteOrigin={remoteOrigin} onPair={setPairing} disabled={pairing !== null} />
      {pairing && (
        <PairDialog
          target={pairing.target}
          formFactor={pairing.formFactor}
          onClose={() => setPairing(null)}
        />
      )}
    </>
  );
}

function PairDialog({
  onClose,
  target,
  formFactor,
}: {
  onClose: () => void;
  target: PairingTarget;
  formFactor?: FormFactor | undefined;
}) {
  const [code, setCode] = useState<PairingCode | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    session
      .authed((token) => createPairingCode(token, formFactor ? { target, formFactor } : { target }))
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
    <div className="dialog" role="dialog" aria-label={t("settings.pairDevice")}>
      <h3>{t("settings.pairDevice")}</h3>
      {error && <p className="error">{error}</p>}
      {!code && !error && <p className="muted">{t("settings.pairCreating")}</p>}
      {code && (
        <>
          <p>
            {t("settings.pairCode")} <strong className="code">{code.code}</strong>
            {t("settings.pairValidUntil", { time: formatTimeSeconds(code.expiresAt) })}
          </p>
          <p className="url">{code.url}</p>
          {qr && <img className="qr" src={qr} alt={t("settings.qrAlt", { url: code.url })} />}
        </>
      )}
      <button type="button" onClick={onClose}>
        {t("settings.close")}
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
      <Toggle
        className="notify-toggle"
        checked={view.on}
        disabled={!view.supported || busy}
        onChange={toggle}
        label={t("settings.desktopNotificationsToggle")}
      />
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

  async function takeRight(device: Device, right: DeviceRight) {
    try {
      const rest = knownRights(device.rights).filter((one) => one !== right);
      await session.authed((token) => setDeviceRights(token, device.deviceId, rest));
      reload();
    } catch (failure) {
      setError(failureText(failure));
    }
  }

  async function revoke(device: Device) {
    if (!window.confirm(t("settings.revokeConfirm", { name: device.name, self: device.current })))
      return;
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
    <section className="settings-stack">
      <p className="settings-nav">
        <a className="btn btn-sm" href="/" onClick={linkTo("/")}>
          {t("common.back")}
        </a>
      </p>
      <AppearanceSettings sidebarStore={meadowSettings} />
      <ProjectsSettings />
      <MeadowSettings />
      <DeviceNameCard />
      <MachinesCard />
      <SettingsCard title={t("settings.devices")}>
        {error && <p className="error">{error}</p>}
        {devices === null && !error && <p className="muted">{t("common.loading")}</p>}
        {devices && <DevicesList devices={devices} onRevoke={revoke} onTakeRight={takeRight} />}
        <DevicePairing remoteOrigin={meta?.remoteOrigin ?? null} />
      </SettingsCard>
      <SettingsCard title={t("settings.desktopNotifications")}>
        <DesktopNotificationsToggle deps={{ session, notification: browserNotificationApi() }} />
      </SettingsCard>
      <SettingsCard title={t("alerts.heading")}>
        <AlertsSwitch heading={false} />
      </SettingsCard>
      <UpdatesCard />
      <SettingsCard title={t("settings.core")}>
        <p className="muted">
          {meta
            ? t("settings.coreVersion", { core: meta.coreVersion, api: meta.apiVersion })
            : t("settings.coreUnavailable")}
        </p>
      </SettingsCard>
    </section>
  );
}
