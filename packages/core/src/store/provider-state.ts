/**
 * FB-49 (AD-105): the key-value storage of a provider plugin (`provider_state`). Values are JSON
 * text, metadata only. The runtime enforces the size and key limits; this module only reads and
 * writes rows.
 */
import type { Db } from "./db.ts";

/** One stored value with its serialised size (bytes), for the runtime's accounting. */
export interface StoredProviderValue {
  value: unknown;
  bytes: number;
}

/** Every key of `provider`; a row whose JSON no longer parses is skipped. */
export function loadProviderState(db: Db, provider: string): Map<string, StoredProviderValue> {
  const rows = db
    .prepare("SELECT key, value_json FROM provider_state WHERE provider = ? ORDER BY key")
    .all(provider) as unknown as Array<{ key: string; value_json: string }>;
  const state = new Map<string, StoredProviderValue>();
  for (const row of rows) {
    try {
      state.set(row.key, {
        value: JSON.parse(row.value_json) as unknown,
        bytes: Buffer.byteLength(row.value_json),
      });
    } catch {
      // Unreadable value: the plugin writes it again.
    }
  }
  return state;
}

export function putProviderState(
  db: Db,
  provider: string,
  key: string,
  valueJson: string,
  at: number,
): void {
  db.prepare(
    "INSERT INTO provider_state (provider, key, value_json, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (provider, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
  ).run(provider, key, valueJson, at);
}

export function deleteProviderState(db: Db, provider: string, key: string): void {
  db.prepare("DELETE FROM provider_state WHERE provider = ? AND key = ?").run(provider, key);
}

/** Every key of `provider` (a removed machine). */
export function deleteAllProviderState(db: Db, provider: string): void {
  db.prepare("DELETE FROM provider_state WHERE provider = ?").run(provider);
}
