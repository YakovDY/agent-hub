import { z } from "zod";

/** Crockford base32 as used by ULIDs (no I, L, O, U). */
const ULID = "[0-9A-HJKMNP-TV-Z]{26}";

/** UTC ISO 8601 with milliseconds, e.g. `2026-12-01T17:30:00.123Z`. */
export const Time = z.iso.datetime({ precision: 3 });
export type Time = z.infer<typeof Time>;

/** Paired device id: `dev_` + ULID. */
export const DeviceId = z.string().regex(new RegExp(`^dev_${ULID}$`));
export type DeviceId = z.infer<typeof DeviceId>;

/** Client-generated command id: `cmd_` + ULID; results are kept 24 h. */
export const CommandId = z.string().regex(new RegExp(`^cmd_${ULID}$`));
export type CommandId = z.infer<typeof CommandId>;

/** Wall-clock epoch ms as the contract's `Time` string. */
export function toTime(ms: number): Time {
  return new Date(ms).toISOString();
}
