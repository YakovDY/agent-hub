import { z } from "zod";
import { CommandId } from "./common.ts";
import { PairingCode } from "./devices.ts";
import { ErrorBody } from "./errors.ts";
import { Project, ProjectName } from "./projects.ts";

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
  projectsRegister: "projects.register",
  projectsUpdate: "projects.update",
  projectsRemove: "projects.remove",
  sessionsRemove: "sessions.remove",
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

/**
 * `projects.register`. `path` is absolute or `~`-prefixed (any other shape is 400
 * `bad_request`); the core stores its realpath. `name` defaults to the realpath's basename.
 * `color` is a plain string here so a malformed value reaches the core and is rejected with
 * `color_invalid`; without it the core picks the palette colour (AD-34).
 */
export const ProjectsRegister = CommandBase.extend({
  path: z.string().regex(/^(?:\/|~$|~\/)/),
  name: ProjectName.optional(),
  color: z.string().optional(),
});
export type ProjectsRegister = z.infer<typeof ProjectsRegister>;
export const ProjectsRegisterAccepted = CommandAccepted(z.object({ project: Project }));
export type ProjectsRegisterAccepted = z.infer<typeof ProjectsRegisterAccepted>;

/** `projects.update`: rename and/or recolour (any upper-case `#RRGGBB`); at least one field. */
export const ProjectsUpdate = CommandBase.extend({
  projectId: z.string(),
  name: ProjectName.optional(),
  color: z.string().optional(),
}).refine((body) => body.name !== undefined || body.color !== undefined, {
  message: "name or color is required",
});
export type ProjectsUpdate = z.infer<typeof ProjectsUpdate>;
export const ProjectsUpdateAccepted = CommandAccepted(z.object({ project: Project }));
export type ProjectsUpdateAccepted = z.infer<typeof ProjectsUpdateAccepted>;

/**
 * `projects.remove`: deletes the project and its session rows from the hub only; nothing in
 * the directory or in Claude Code's data changes. Re-registering starts fresh.
 */
export const ProjectsRemove = CommandBase.extend({
  projectId: z.string(),
});
export type ProjectsRemove = z.infer<typeof ProjectsRemove>;
export const ProjectsRemoveAccepted = CommandAccepted(z.object({}));
export type ProjectsRemoveAccepted = z.infer<typeof ProjectsRemoveAccepted>;

/**
 * `sessions.remove`: a hub-only flag (AD-26), allowed when the session is idle, asleep or
 * ended. Nothing is sent to the agent, its process or its files; the flag clears when the
 * session is resumed (row R1).
 */
export const SessionsRemove = CommandBase.extend({
  sessionId: z.string(),
});
export type SessionsRemove = z.infer<typeof SessionsRemove>;
export const SessionsRemoveAccepted = CommandAccepted(z.object({}));
export type SessionsRemoveAccepted = z.infer<typeof SessionsRemoveAccepted>;
