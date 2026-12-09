import { z } from "zod";
import { DEFAULT_SIDEBAR_WIDTH } from "../../sidebar-width.ts";

/**
 * Meadow settings (AD-94): every field a finite number with `min`, `max`, `step` and a default.
 * `animSpeed` (a multiplier on each animation's own fps) replaces the arch's `animFps`
 * (plan change log, 2026-12-07). In this story there is no tab and no persistence: the store is
 * in memory, so the defaults apply.
 */
export const SETTING_FIELDS = {
  slimeScale: { default: 3, min: 1, max: 6, step: 1 },
  subagentScale: { default: 2, min: 1, max: 6, step: 1 },
  moveSpeed: { default: 10, min: 0, max: 60, step: 1 },
  subagentSpeedFactor: { default: 1.5, min: 0.5, max: 4, step: 0.1 },
  subagentRadius: { default: 28, min: 8, max: 120, step: 1 },
  animSpeed: { default: 1, min: 0.25, max: 3, step: 0.05 },
  holdMs: { default: 2000, min: 0, max: 4000, step: 100 },
  liftHeight: { default: 12, min: 2, max: 60, step: 1 },
  translucency: { default: 10, min: 0, max: 60, step: 1 },
  sidebarWidth: { default: DEFAULT_SIDEBAR_WIDTH, min: 320, max: 720, step: 10 },
} as const;

export type SettingKey = keyof typeof SETTING_FIELDS;

const shape = Object.fromEntries(
  Object.entries(SETTING_FIELDS).map(([key, f]) => [
    key,
    z.number().finite().min(f.min).max(f.max).default(f.default),
  ]),
) as Record<SettingKey, z.ZodDefault<z.ZodNumber>>;

export const MeadowSettings = z.object(shape);
export type MeadowSettings = z.infer<typeof MeadowSettings>;

export const DEFAULT_SETTINGS: MeadowSettings = MeadowSettings.parse({});

export interface SettingsStore {
  get(): MeadowSettings;
  set(patch: Partial<MeadowSettings>): void;
  subscribe(listener: () => void): () => void;
}

/** In-memory store (no persistence until story 4); invalid values are rejected by the schema. */
export function createSettingsStore(initial: Partial<MeadowSettings> = {}): SettingsStore {
  let current = MeadowSettings.parse({ ...DEFAULT_SETTINGS, ...initial });
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set(patch) {
      current = MeadowSettings.parse({ ...current, ...patch });
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
