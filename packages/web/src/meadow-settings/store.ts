import { useSyncExternalStore } from "react";
import { type DeviceKv, deviceKv } from "../auth/device-store.ts";
import { clampSettings, type MeadowSettings } from "./schema.ts";

/** The record key in the `device` store of the `agent-hub` IndexedDB (AD-94). */
export const SETTINGS_KEY = "meadow-settings";

export interface PersistentSettingsStore {
  get(): MeadowSettings;
  set(patch: Partial<MeadowSettings>): void;
  /** Every key back to its default, applied and saved. */
  reset(): void;
  subscribe(listener: () => void): () => void;
  /** Reads the stored record once; idempotent, never throws (an unreadable store gives defaults). */
  load(): Promise<void>;
  /** A save failed: the value stays live in memory. */
  saveError(): boolean;
}

export interface PersistentOptions {
  kv: DeviceKv;
  debounceMs?: number;
  /** Timer seam for tests: schedules `fn` after `ms`, returns a cancel function. */
  schedule?: (fn: () => void, ms: number) => () => void;
}

const realSchedule = (fn: () => void, ms: number): (() => void) => {
  const id = setTimeout(fn, ms);
  return () => clearTimeout(id);
};

/**
 * The meadow settings, kept per device (AD-94): in memory first, so a change applies at once,
 * and saved to IndexedDB after `debounceMs` of quiet. Values are clamped on read and on write;
 * a failed read gives the defaults and a failed save keeps the value live. Never sent to the core.
 */
export function createPersistentSettingsStore(options: PersistentOptions): PersistentSettingsStore {
  const { kv, debounceMs = 300, schedule = realSchedule } = options;
  let current = clampSettings({});
  let failed = false;
  let loading: Promise<void> | null = null;
  let touched = false;
  let cancel: (() => void) | null = null;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of [...listeners]) listener();
  };

  const save = async (): Promise<void> => {
    cancel = null;
    try {
      await kv.put(SETTINGS_KEY, current);
      if (failed) {
        failed = false;
        notify();
      }
    } catch {
      failed = true;
      notify();
    }
  };
  const queueSave = () => {
    cancel?.();
    cancel = schedule(() => void save(), debounceMs);
  };
  const apply = (next: MeadowSettings) => {
    current = next;
    touched = true;
    notify();
    queueSave();
  };

  return {
    get: () => current,
    saveError: () => failed,
    set: (patch) => apply(clampSettings({ ...current, ...patch })),
    // The meadow switch is a choice, not a tuning value: a reset keeps it.
    reset: () => apply(clampSettings({ meadowOn: current.meadowOn })),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    load() {
      loading ??= (async () => {
        let stored: unknown;
        try {
          stored = await kv.get(SETTINGS_KEY);
        } catch {
          return;
        }
        // A change made before the read finished wins over the stored record.
        if (touched || stored === undefined || stored === null) return;
        current = clampSettings(stored);
        notify();
      })();
      return loading;
    },
  };
}

const noDb = () => Promise.reject(new Error("no indexedDB"));

/**
 * The page's one instance. A missing IndexedDB makes every read and write reject, which the
 * store turns into defaults and the save-error note.
 */
export const meadowSettings = createPersistentSettingsStore({
  kv: {
    get: (key) => (typeof indexedDB === "undefined" ? noDb() : deviceKv.get(key)),
    put: (key, value) => (typeof indexedDB === "undefined" ? noDb() : deviceKv.put(key, value)),
  },
});

/** The settings as React state; starts the one-time load on first use. */
export function useMeadowSettings(store: PersistentSettingsStore = meadowSettings): MeadowSettings {
  return useSyncExternalStore(
    (listener) => {
      void store.load();
      return store.subscribe(listener);
    },
    store.get,
    store.get,
  );
}

export function useSettingsSaveError(store: PersistentSettingsStore = meadowSettings): boolean {
  return useSyncExternalStore(store.subscribe, store.saveError, store.saveError);
}
