/**
 * This browser's device record in IndexedDB: database `agent-hub`, store `device`, key `self`.
 * The private key is non-extractable; the browser keeps it as a `CryptoKey` and never exposes its
 * bytes. Every interface served from one origin shares this record, so a browser paired once
 * stays paired in all of them. These names never change.
 */
export interface DeviceRecord {
  deviceId: string;
  keyPair: CryptoKeyPair;
  name: string;
  pairedAt: string;
}

/** Where the device record is kept. `R` lets an interface add fields of its own to it. */
export interface DeviceStore<R extends DeviceRecord = DeviceRecord> {
  load(): Promise<R | null>;
  save(record: R): Promise<void>;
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

/**
 * Runs one request on the device store of this origin. For an interface's own small per-device
 * settings beside the record: use a key of your own, never `self`.
 */
export async function runDeviceTransaction<T>(
  mode: "readonly" | "readwrite",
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

/** The browser's store. It saves the whole record, fields it does not know included. */
export function indexedDbStore<R extends DeviceRecord = DeviceRecord>(): DeviceStore<R> {
  return {
    async load() {
      const record = await runDeviceTransaction<R | undefined>("readonly", (store) =>
        store.get(KEY),
      );
      return record ?? null;
    },
    async save(record) {
      await runDeviceTransaction("readwrite", (store) => store.put(record, KEY));
    },
    async clear() {
      await runDeviceTransaction("readwrite", (store) => store.delete(KEY));
    },
  };
}

/** A record that lives as long as the process: for Node, and for tests. */
export function memoryStore<R extends DeviceRecord = DeviceRecord>(
  initial: R | null = null,
): DeviceStore<R> {
  let record = initial;
  return {
    async load() {
      return record;
    },
    async save(next) {
      record = next;
    },
    async clear() {
      record = null;
    },
  };
}
