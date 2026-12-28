import { z } from "zod";
import { CoreOs } from "./folders.ts";

/** FB-83: in `Meta.features` of a core another hub can connect to (role, `after`, filter). */
export const CORE_LINK_FEATURE = "core-link-1";

/**
 * FB-83 R5: the core records a start before a steer command runs and answers
 * `POST /api/v1/command-outcomes`; another hub steers only a core that has it.
 */
export const CORE_CONTROL_FEATURE = "core-control-1";

/** FB-104: the core knows the `projects` right of a device (folders, registering a project). */
export const CORE_PROJECTS_FEATURE = "core-projects-1";

/**
 * FB-83 R6: another hub may read the shared and mentioned files of this hub's sessions, and
 * upload files to them.
 */
export const CORE_BYTES_FEATURE = "core-bytes-1";

/**
 * FB-116: the core knows the `gateway` right, answers `GET /api/v1/links` and carries requests
 * under `/api/v1/via/`. A core without it refuses the right's very name.
 */
export const CORE_GATEWAY_FEATURE = "core-gateway-1";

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
