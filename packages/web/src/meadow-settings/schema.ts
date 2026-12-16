import { z } from "zod";

/**
 * Meadow settings (AD-94): every field a finite number with `min`, `max`, `step` and a default.
 * `animSpeed` (a multiplier on each animation's own fps) replaces the arch's `animFps`. This
 * module is pure and sits outside `meadow/` so the eager layout (sidebar width) and the Settings
 * page can use it without reaching the meadow's code (AD-96).
 */
export const SETTING_FIELDS = {
  slimeScale: { default: 3, min: 1, max: 6, step: 1 },
  subagentScale: { default: 3, min: 1, max: 6, step: 1 },
  moveSpeed: { default: 10, min: 0, max: 60, step: 1 },
  subagentSpeedFactor: { default: 1.5, min: 0.5, max: 4, step: 0.1 },
  subagentRadius: { default: 28, min: 8, max: 120, step: 1 },
  /** FB-58: how much faster than `moveSpeed` an asleep slime walks to the dormitory. */
  gatherSpeedFactor: { default: 2, min: 0.5, max: 4, step: 0.25 },
  /** FB-58: the longest gather walk, art px; a farther slime fades and reappears this far away. */
  gatherMaxWalk: { default: 200, min: 0, max: 2000, step: 10 },
  animSpeed: { default: 1, min: 0.25, max: 3, step: 0.05 },
  holdMs: { default: 2000, min: 0, max: 4000, step: 100 },
  liftHeight: { default: 12, min: 2, max: 60, step: 1 },
  translucency: { default: 10, min: 0, max: 60, step: 1 },
  sidebarWidth: { default: 440, min: 320, max: 720, step: 10 },
  /** FB-39: 0 = sidebar on the left (default), 1 = on the right. Additive: old records read as 0. */
  sidebarSide: { default: 0, min: 0, max: 1, step: 1 },
  /** FB-46: 1 = the meadow is mounted on this device (default), 0 = not mounted at all. */
  meadowOn: { default: 1, min: 0, max: 1, step: 1 },
} as const;

export type SettingKey = keyof typeof SETTING_FIELDS;
export const SETTING_KEYS = Object.keys(SETTING_FIELDS) as SettingKey[];

/** Default sidebar width, CSS px. */
export const DEFAULT_SIDEBAR_WIDTH = SETTING_FIELDS.sidebarWidth.default;

const shape = Object.fromEntries(
  Object.entries(SETTING_FIELDS).map(([key, f]) => [
    key,
    z.number().finite().min(f.min).max(f.max).default(f.default),
  ]),
) as Record<SettingKey, z.ZodDefault<z.ZodNumber>>;

export const MeadowSettings = z.object(shape);
export type MeadowSettings = z.infer<typeof MeadowSettings>;

export const DEFAULT_SETTINGS: MeadowSettings = MeadowSettings.parse({});

/** The value inside the key's bounds; a non-finite number gives the key's default. */
export function clampValue(key: SettingKey, n: unknown): number {
  const f = SETTING_FIELDS[key];
  if (typeof n !== "number" || !Number.isFinite(n)) return f.default;
  return Math.min(f.max, Math.max(f.min, n));
}

/**
 * Any stored value as valid settings: missing and non-number values take the default,
 * out-of-bounds values are clamped, unknown keys are dropped (AD-94).
 */
export function clampSettings(raw: unknown): MeadowSettings {
  const src = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const out = { ...DEFAULT_SETTINGS };
  for (const key of SETTING_KEYS) out[key] = clampValue(key, src[key]);
  return out;
}
