import { z } from "zod";
import { Time } from "./common.ts";
import { PairingCode } from "./devices.ts";
import { Epoch } from "./meta.ts";

/**
 * Local admin socket (`$AGENT_HUB_HOME/admin.sock`, AD-29). These shapes are for the CLI
 * only and are not part of the interface API's `schema/v1.json`.
 */

/** `POST /admin/v1/pairing-codes`. */
export const AdminPairingCode = PairingCode;
export type AdminPairingCode = z.infer<typeof AdminPairingCode>;

/** `GET /admin/v1/status`. `health` is open: later stories add the `Health` fields. */
export const AdminStatus = z.object({
  coreVersion: z.string(),
  apiVersion: z.literal(1),
  epoch: Epoch,
  pid: z.number().int(),
  startedAt: Time,
  ports: z.object({
    api: z.number().int(),
    hook: z.number().int(),
  }),
  counts: z.object({
    devices: z.number().int(),
    projects: z.number().int(),
    sessions: z.number().int(),
    sockets: z.number().int(),
  }),
  health: z.looseObject({
    store: z.enum(["ok", "failing"]),
  }),
});
export type AdminStatus = z.infer<typeof AdminStatus>;
