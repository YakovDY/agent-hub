import { z } from "zod";

/** Boot epoch: `ep_` + ULID, new on every core start (AD-11). */
export const Epoch = z.string().regex(/^ep_[0-9A-HJKMNP-TV-Z]{26}$/);

/** `GET /api/meta`: versions and boot epoch; no auth. */
export const Meta = z.object({
  apiVersion: z.literal(1),
  minClientVersion: z.string(),
  coreVersion: z.string(),
  epoch: Epoch,
  /** E06: the tunnel's HTTPS origin, or null when none is configured. */
  remoteOrigin: z.string().nullable().optional(),
});
export type Meta = z.infer<typeof Meta>;
