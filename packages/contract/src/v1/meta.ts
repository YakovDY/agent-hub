import { z } from "zod";
import { CoreOs } from "./folders.ts";

/** FB-83: in `Meta.features` of a core another hub can connect to (role, `after`, filter). */
export const CORE_LINK_FEATURE = "core-link-1";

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
  /** FB-83: what this core can do beyond v1 (`CORE_LINK_FEATURE`); absent from an older core. */
  features: z.array(z.string()).optional(),
  /** FB-83: the OS the core runs on; absent from an older core. */
  os: CoreOs.optional(),
});
export type Meta = z.infer<typeof Meta>;
