// The device store as it was in the web client before the library (FB-106 S4a), kept as it was:
// it writes the records that the new code must still read.
/**
 * This browser's device record in IndexedDB: database `agent-hub`, store `device`, one
 * record `{deviceId, keyPair, name, pairedAt, notify?}`. The private key is non-extractable; the
 * browser keeps it as a `CryptoKey` and never exposes its bytes.
 */
export interface DeviceRecord {
  deviceId: string;
  keyPair: CryptoKeyPair;
  name: string;
  pairedAt: string;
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

export interface DeviceStore {
  load(): Promise<DeviceRecord | null>;
  save(record: DeviceRecord): Promise<void>;
  clear(): Promise<void>;
}

const DB_NAME = "agent-hub";
const STORE = "device";
const KEY = "self";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) {
        request.result.createObjectStore(STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function run<T>(
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = action(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export const indexedDbDeviceStore: DeviceStore = {
  async load() {
    const record = await run<DeviceRecord | undefined>("readonly", (store) => store.get(KEY));
    return record ?? null;
  },
  async save(record) {
    await run("readwrite", (store) => store.put(record, KEY));
  },
  async clear() {
    await run("readwrite", (store) => store.delete(KEY));
  },
};

/**
 * Other per-device records beside `self` in the same store (same database, same version): the
 * meadow settings (AD-94). `clear()` above deletes only `self`, so these survive unpairing.
 */
export interface DeviceKv {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): Promise<void>;
}

export const deviceKv: DeviceKv = {
  async get(key) {
    return await run<unknown>("readonly", (store) => store.get(key));
  },
  async put(key, value) {
    await run("readwrite", (store) => store.put(value, key));
  },
};
