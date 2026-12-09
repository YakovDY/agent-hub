import { clampSettings, type MeadowSettings } from "../../meadow-settings/schema.ts";

export {
  clampSettings,
  clampValue,
  DEFAULT_SETTINGS,
  MeadowSettings,
  SETTING_FIELDS,
  type SettingKey,
} from "../../meadow-settings/schema.ts";

export interface SettingsStore {
  get(): MeadowSettings;
  /** Applies a patch; values are clamped into their bounds, so a stray value never breaks a frame. */
  set(patch: Partial<MeadowSettings>): void;
  subscribe(listener: () => void): () => void;
}

/** In-memory store; the persistent one wraps it (`meadow-settings/store.ts`). */
export function createSettingsStore(initial: Partial<MeadowSettings> = {}): SettingsStore {
  let current = clampSettings(initial);
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set(patch) {
      current = clampSettings({ ...current, ...patch });
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
