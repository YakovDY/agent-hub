import type { Device, Meta, PairingCode } from "@agent-hub/contract";
import QRCode from "qrcode";
import { useCallback, useEffect, useState } from "react";
import { ApiError, NetworkError } from "../api/client.ts";
import { createPairingCode, listDevices, revokeDevice } from "../api/devices.ts";
import { fetchMeta } from "../api/meta.ts";
import { events } from "../app-state.ts";
import { session } from "../auth/session.ts";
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

function PairDialog({ onClose }: { onClose: () => void }) {
  const [code, setCode] = useState<PairingCode | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    session
      .authed((token) => createPairingCode(token))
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
  }, []);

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

/**
 * `/settings`: projects (register, rename, recolour, remove), paired devices (current
 * marked), "Pair a device", revoke, core versions.
 */
export function SettingsPage() {
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pairing, setPairing] = useState(false);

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
      if (event.type === "device.paired" || event.type === "device.revoked") reload();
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
      {devices && (
        <ul className="devices">
          {devices.map((device) => (
            <li key={device.deviceId} data-current={device.current}>
              <div>
                <strong>{device.name}</strong>
                {device.current && <span className="chip">this device</span>}
                <div className="muted small">
                  Paired {formatTime(device.createdAt)} · last seen {formatTime(device.lastSeenAt)}
                </div>
              </div>
              <button type="button" onClick={() => revoke(device)}>
                Revoke
              </button>
            </li>
          ))}
        </ul>
      )}
      <button type="button" onClick={() => setPairing(true)} disabled={pairing}>
        Pair a device
      </button>
      {pairing && <PairDialog onClose={() => setPairing(false)} />}
      <h2>Core</h2>
      <p className="muted">
        {meta ? `core ${meta.coreVersion} · API v${meta.apiVersion}` : "Core version unavailable."}
      </p>
    </section>
  );
}
