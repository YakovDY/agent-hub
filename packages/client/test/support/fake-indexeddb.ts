/** Just enough of IndexedDB for the device store: databases, stores and records kept in memory. */
export function fakeIndexedDb() {
  const databases = new Map<string, Map<string, Map<unknown, unknown>>>();
  const later = (run: () => void) => queueMicrotask(run);
  const factory = {
    open(name: string) {
      const stores = databases.get(name) ?? new Map<string, Map<unknown, unknown>>();
      const fresh = !databases.has(name);
      databases.set(name, stores);
      const db = {
        objectStoreNames: { contains: (store: string) => stores.has(store) },
        createObjectStore: (store: string) => stores.set(store, new Map()),
        close: () => {},
        transaction(store: string) {
          const records = stores.get(store);
          if (!records) throw new Error(`no store ${store}`);
          const tx: Record<string, unknown> = {};
          const done = <T>(result: T) => {
            const request = { result };
            later(() => (tx.oncomplete as () => void)?.());
            return request;
          };
          tx.objectStore = () => ({
            get: (key: unknown) => done(records.get(key)),
            put: (value: unknown, key: unknown) => done(void records.set(key, value)),
            delete: (key: unknown) => done(void records.delete(key)),
          });
          return tx;
        },
      };
      const request: Record<string, unknown> = { result: db };
      later(() => {
        if (fresh) (request.onupgradeneeded as () => void)?.();
        (request.onsuccess as () => void)?.();
      });
      return request;
    },
  };
  return { factory: factory as unknown as IDBFactory, databases };
}
