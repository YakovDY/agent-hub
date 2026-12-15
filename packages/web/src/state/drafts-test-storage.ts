/** Test doubles for `localStorage` (FB-79 draft tests). */
export function memoryStorage(initial: Record<string, string> = {}): Storage {
  const data = new Map(Object.entries(initial));
  return {
    get length() {
      return data.size;
    },
    key: (i: number) => [...data.keys()][i] ?? null,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, String(v)),
    removeItem: (k: string) => void data.delete(k),
    clear: () => data.clear(),
  };
}

/** Storage as in a locked-down private mode: every access throws. */
export function throwingStorage(): Storage {
  const boom = () => {
    throw new DOMException("denied", "SecurityError");
  };
  return {
    get length(): number {
      return boom() as never;
    },
    key: boom,
    getItem: boom,
    setItem: boom,
    removeItem: boom,
    clear: boom,
  };
}
