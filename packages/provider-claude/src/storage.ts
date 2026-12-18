/**
 * The plugin's own key-value storage (AD-105) as the Claude parts use it: a local map filled from
 * `welcome.storage`, so a read sees the plugin's own writes at once, while every write also goes
 * to the core as a `storage.put` / `storage.delete` event (write-behind there). Values are plain
 * JSON, metadata only (AD-18).
 */

/** What the plugin sends to the core: the two storage events. */
export type StorageEmit = (
  ev: "storage.put" | "storage.delete",
  data: { key: string; value?: unknown },
) => void;

export interface PluginStorage {
  /** The stored JSON value of `key`, or undefined. */
  get(key: string): unknown;
  /** Every key that starts with `prefix`, sorted. */
  keys(prefix: string): string[];
  put(key: string, value: unknown): void;
  delete(key: string): void;
}

/** Storage over a local map; `emit` null keeps it local (tests). */
export class MapStorage implements PluginStorage {
  private readonly map = new Map<string, unknown>();
  private readonly emit: StorageEmit | null;

  constructor(emit: StorageEmit | null = null, initial: Readonly<Record<string, unknown>> = {}) {
    this.emit = emit;
    this.load(initial);
  }

  /** Replaces the local view with what `welcome` carried (the core's stored keys). */
  load(stored: Readonly<Record<string, unknown>>): void {
    this.map.clear();
    for (const [key, value] of Object.entries(stored)) this.map.set(key, value);
  }

  get(key: string): unknown {
    return this.map.get(key);
  }

  keys(prefix: string): string[] {
    return [...this.map.keys()].filter((key) => key.startsWith(prefix)).sort();
  }

  put(key: string, value: unknown): void {
    this.map.set(key, value);
    this.emit?.("storage.put", { key, value });
  }

  delete(key: string): void {
    if (!this.map.delete(key)) return;
    this.emit?.("storage.delete", { key });
  }
}

/** An in-memory storage with no core behind it, for tests. */
export function memoryStorage(initial: Readonly<Record<string, unknown>> = {}): MapStorage {
  return new MapStorage(null, initial);
}
