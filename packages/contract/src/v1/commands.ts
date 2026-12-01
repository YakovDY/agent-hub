import { z } from "zod";
import { CommandId } from "./common.ts";
import { PairingCode } from "./devices.ts";
import { ErrorBody } from "./errors.ts";

/** Every command body carries a client-generated `commandId`. */
export const CommandBase = z.object({
  commandId: CommandId,
});
export type CommandBase = z.infer<typeof CommandBase>;

/** HTTP 200 for an accepted command; a repeat with the same id and body returns it again. */
export function CommandAccepted<T extends z.ZodType>(result: T) {
  return z.object({
    commandId: z.string(),
    status: z.literal("accepted"),
    result,
  });
}

/** 4xx for a command rejected with a closed-list reason code. */
export const CommandRejected = z.object({
  commandId: z.string(),
  status: z.literal("rejected"),
  error: ErrorBody,
});
export type CommandRejected = z.infer<typeof CommandRejected>;

/** Command names served under `POST /api/v1/commands/<name>`. */
export const CommandNames = {
  devicesCreatePairingCode: "devices.createPairingCode",
  devicesRevoke: "devices.revoke",
} as const;
export type CommandName = (typeof CommandNames)[keyof typeof CommandNames];

/** `devices.createPairingCode`: never persisted; a repeat within 5 min returns the same code. */
export const DevicesCreatePairingCode = CommandBase;
export type DevicesCreatePairingCode = z.infer<typeof DevicesCreatePairingCode>;
export const DevicesCreatePairingCodeAccepted = CommandAccepted(PairingCode);
export type DevicesCreatePairingCodeAccepted = z.infer<typeof DevicesCreatePairingCodeAccepted>;

/** `devices.revoke`: any device may revoke any device, itself included. */
export const DevicesRevoke = CommandBase.extend({
  deviceId: z.string(),
});
export type DevicesRevoke = z.infer<typeof DevicesRevoke>;
export const DevicesRevokeAccepted = CommandAccepted(z.object({}));
export type DevicesRevokeAccepted = z.infer<typeof DevicesRevokeAccepted>;
