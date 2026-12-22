/**
 * This browser as a paired device: `@agent-hub/client` keeps the key, pairs, signs in and renews
 * the token; our client keeps its notification and alert choices in the same device record.
 */
import { DeviceSession, type DeviceSessionDeps } from "@agent-hub/client/internal";
import { pairDevice, requestChallenge, requestToken } from "../api/devices.ts";
import { type AlertsLayout, type DeviceRecord, indexedDbDeviceStore } from "./device-store.ts";

export { type AuthState as SessionState, NotPairedError } from "@agent-hub/client";
export { TOKEN_REFRESH_MS } from "@agent-hub/client/internal";

export type SessionDeps = DeviceSessionDeps<DeviceRecord>;

export class Session extends DeviceSession<DeviceRecord> {
  /** This device opted in to desktop notifications (E03 AD-57); absent in the record = off. */
  notifyEnabled(): boolean {
    return this.record?.notify === true;
  }

  /**
   * The opt-in as stored now: read from the device store, so a choice made in another window
   * of this browser applies without a reload. Rejects when the store fails.
   */
  async notifyStored(): Promise<boolean> {
    return (await this.deps.store.load())?.notify === true;
  }

  /**
   * Keeps the desktop notifications choice in the device record (the whole record is saved).
   * The choice changes only when the save succeeds.
   */
  async setNotify(on: boolean): Promise<void> {
    await this.patchStored((record) => ({ ...record, notify: on }));
  }

  /** The alerts choice as stored now (another window may have changed it). */
  async alertsStored(): Promise<AlertsLayout | null> {
    return (await this.deps.store.load())?.alerts ?? null;
  }

  /** The layout this device turned push alerts on from; null when they are off (E06 AD-74). */
  alertsLayout(): AlertsLayout | null {
    return this.record?.alerts ?? null;
  }

  /**
   * Keeps the push alerts choice in the device record (the service worker reads it to pick the
   * layout a tap opens). The choice changes only when the save succeeds.
   */
  async setAlerts(layout: AlertsLayout | null): Promise<void> {
    await this.patchStored((record) => {
      const { alerts: _previous, ...rest } = record;
      return layout === null ? rest : { ...rest, alerts: layout };
    });
  }
}

export const session = new Session({
  store: indexedDbDeviceStore,
  api: { pairDevice, requestChallenge, requestToken },
  subtle: globalThis.crypto?.subtle,
  now: () => Date.now(),
});
