/**
 * This browser's device record: the record and its store come from `@agent-hub/client` (database
 * `agent-hub`, store `device`, key `self`); our client adds its notification and alert choices to
 * the record, and keeps other per-device settings beside it.
 */
import {
  type DeviceRecord as BaseDeviceRecord,
  type DeviceStore as BaseDeviceStore,
  indexedDbStore,
} from "@agent-hub/client";
import { runDeviceTransaction } from "@agent-hub/client/internal";

export interface DeviceRecord extends BaseDeviceRecord {
  /**
   * Desktop notifications opted in on this device (E03 AD-57). Absent (records paired before
   * E03) means off.
   */
  notify?: boolean;
  /**
   * This device wants push alerts (E06 AD-74), and from which layout it turned them on: the
   * service worker opens `/m/a/<id>` for `phone` and `/attention/<id>` for `desktop`. Absent
   * means alerts were not turned on.
   */
  alerts?: AlertsLayout;
}

export type AlertsLayout = "phone" | "desktop";

export type DeviceStore = BaseDeviceStore<DeviceRecord>;

export const indexedDbDeviceStore: DeviceStore = indexedDbStore<DeviceRecord>();

/**
 * Other per-device records beside `self` in the same store (same database, same version): the
 * meadow settings (AD-94). Unpairing deletes only `self`, so these survive it.
 */
export interface DeviceKv {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): Promise<void>;
}

export const deviceKv: DeviceKv = {
  async get(key) {
    return await runDeviceTransaction<unknown>("readonly", (store) => store.get(key));
  },
  async put(key, value) {
    await runDeviceTransaction("readwrite", (store) => store.put(value, key));
  },
};
