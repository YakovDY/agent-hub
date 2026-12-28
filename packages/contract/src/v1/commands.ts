import { z } from "zod";
import { CommandId, Time } from "./common.ts";
import { Device, DeviceRights, PairingCode } from "./devices.ts";
import { ErrorBody } from "./errors.ts";
import { CoreId } from "./gateway.ts";
import { Machine, MachineId, MachineLabel, MachinePairing, MachinePairingId } from "./machines.ts";
import { PairRequestAnswerResult, PairRequestId } from "./pair-requests.ts";
import { EffortLevel } from "./project-models.ts";
import { Project, ProjectName, SlimeShape } from "./projects.ts";
import { UsageSnapshot } from "./providers.ts";
import { FormFactor, PairingTarget, PushSubscriptionIn, RemoteAccess } from "./remote.ts";
import { Session } from "./sessions.ts";
import { MESSAGE_TEXT_MAX, PermissionMode, SendResult } from "./steer.ts";
import { UpdateStatus } from "./updates.ts";
import { UPLOAD_LIMITS, UploadId } from "./uploads.ts";

/**
 * FB-62 (additive): ids of uploads the message carries. The core composes the final text (the
 * paths of the files and the deletion time) and never takes a path from a client. With
 * attachments the text may be empty.
 */
export const MessageAttachments = z.array(UploadId).max(UPLOAD_LIMITS.perMessageFiles);

function needsTextOrFiles(text: string, attachments: readonly string[] | undefined): boolean {
  return text.length > 0 || (attachments?.length ?? 0) > 0;
}
/** FB-49: launch/continue options by descriptor id, e.g. `{permissions: "plan"}` (AD-111). */
const LaunchOptions = z.record(z.string().max(64), z.string().max(200));

const TEXT_OR_FILES = "text must not be empty unless the message carries attachments";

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
  devicesAnswerPairRequest: "devices.answerPairRequest",
  devicesRequestRights: "devices.requestRights",
  devicesSetRights: "devices.setRights",
  remoteEnable: "remote.enable",
  remoteDisable: "remote.disable",
  machinesPair: "machines.pair",
  machinesCancelPairing: "machines.cancelPairing",
  machinesRename: "machines.rename",
  machinesReconnect: "machines.reconnect",
  machinesRemove: "machines.remove",
  machinesRegisterProject: "machines.registerProject",
  machinesRequestRights: "machines.requestRights",
  machinesOpen: "machines.open",
  pushSubscribe: "push.subscribe",
  pushUnsubscribe: "push.unsubscribe",
  pushTest: "push.test",
  projectsRegister: "projects.register",
  projectsUpdate: "projects.update",
  projectsSetActive: "projects.setActive",
  projectsRemove: "projects.remove",
  sessionsRemove: "sessions.remove",
  sessionsRemoveAsleep: "sessions.removeAsleep",
  sessionsRestore: "sessions.restore",
  sessionsMarkSeen: "sessions.markSeen",
  sessionsRename: "sessions.rename",
  sessionsLaunch: "sessions.launch",
  sessionsSendMessage: "sessions.sendMessage",
  sessionsInterrupt: "sessions.interrupt",
  sessionsStop: "sessions.stop",
  sessionsContinue: "sessions.continue",
  sessionsSetModel: "sessions.setModel",
  sessionsSetPermissionMode: "sessions.setPermissionMode",
  providersRefreshUsage: "providers.refreshUsage",
  updatesCheck: "updates.check",
  updatesInstall: "updates.install",
  updatesRollback: "updates.rollback",
  updatesConfigure: "updates.configure",
  hubConfigure: "hub.configure",
  attentionAnswer: "attention.answer",
  subagentsAskStatus: "subagents.askStatus",
  subagentsMarkFalseAlarm: "subagents.markFalseAlarm",
} as const;
export type CommandName = (typeof CommandNames)[keyof typeof CommandNames];

/** `devices.createPairingCode`: never persisted; a repeat within 5 min returns the same code. */
export const DevicesCreatePairingCode = CommandBase.extend({
  /** E06: `remote` makes a code for the tunnel origin (needs `remoteOrigin`). Default `local`. */
  target: PairingTarget.optional(),
  /** E06: `phone` picks `/m/pair` in the link. Default `desktop`. */
  formFactor: FormFactor.optional(),
});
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
 * `devices.requestRights` (FB-104, a `core` device, for itself): asks this computer's user for
 * rights; the question appears in `pairRequests.changed`. Nothing is granted by the call.
 */
export const DevicesRequestRights = CommandBase.extend({ rights: DeviceRights.min(1) });
export type DevicesRequestRights = z.infer<typeof DevicesRequestRights>;
export const DevicesRequestRightsAccepted = CommandAccepted(z.object({}));
export type DevicesRequestRightsAccepted = z.infer<typeof DevicesRequestRightsAccepted>;

/**
 * `devices.setRights` (FB-104, a person's device): replaces the rights of a `core` device and
 * ends its pending rights request. `device_not_found` 404.
 */
export const DevicesSetRights = CommandBase.extend({
  deviceId: z.string(),
  rights: DeviceRights,
});
export type DevicesSetRights = z.infer<typeof DevicesSetRights>;
export const DevicesSetRightsAccepted = CommandAccepted(z.object({ device: Device }));
export type DevicesSetRightsAccepted = z.infer<typeof DevicesSetRightsAccepted>;

/**
 * `devices.answerPairRequest` (FB-99, a person's device): the user compared the codes. Accepting
 * pairs the other hub with the role `core`; `deviceId` is null when declined. Rejections:
 * `pair_request_not_found` 404 (unknown, expired or already answered), `key_already_paired` 409.
 */
export const DevicesAnswerPairRequest = CommandBase.extend({
  requestId: PairRequestId,
  accept: z.boolean(),
  /**
   * FB-104: the rights the dialog that was answered named. Only these of the asked ones are
   * granted, so a page that does not show them grants none.
   */
  rights: DeviceRights.optional(),
});
export type DevicesAnswerPairRequest = z.infer<typeof DevicesAnswerPairRequest>;
export const DevicesAnswerPairRequestAccepted = CommandAccepted(PairRequestAnswerResult);
export type DevicesAnswerPairRequestAccepted = z.infer<typeof DevicesAnswerPairRequestAccepted>;

/**
 * `remote.enable` (FB-99; a person's device, from a loopback origin only): serves the hub on a
 * free port of this computer's Tailscale address, never Funnel, and applies it without a
 * restart. An address that is already set is answered as it is. Rejections: `local_only` 403,
 * `remote_unavailable` 409 with `details` a `RemoteAccessProblem`.
 */
export const RemoteEnable = CommandBase;
export type RemoteEnable = z.infer<typeof RemoteEnable>;
export const RemoteEnableAccepted = CommandAccepted(z.object({ remote: RemoteAccess }));
export type RemoteEnableAccepted = z.infer<typeof RemoteEnableAccepted>;

/** `remote.disable`: turns off the address `remote.enable` turned on; rejections as above. */
export const RemoteDisable = CommandBase;
export type RemoteDisable = z.infer<typeof RemoteDisable>;
export const RemoteDisableAccepted = CommandAccepted(z.object({ remote: RemoteAccess }));
export type RemoteDisableAccepted = z.infer<typeof RemoteDisableAccepted>;

/**
 * `machines.pair` (FB-83, a person's device): connects another hub. Exactly one of `origin` (that
 * hub shows the same code and its user confirms) or `link` (its "pair another device" link). With
 * `origin` the answer carries `pairing`, followed through `machines.changed`; with `link` the
 * machine is there at once. Rejections: the `machine_*` codes.
 */
export const MachinesPair = CommandBase.extend({
  origin: z.string().min(1).max(512).optional(),
  link: z.string().min(1).max(512).optional(),
  /** FB-116: with `coreId`, pair with that computer through this linked one. */
  via: MachineId.optional(),
  coreId: CoreId.optional(),
  label: MachineLabel.optional(),
}).refine(
  (body) =>
    (body.via === undefined) === (body.coreId === undefined) &&
    [body.origin, body.link, body.via].filter((way) => way !== undefined).length === 1,
  { message: "exactly one of origin, link, or via with coreId" },
);
export type MachinesPair = z.infer<typeof MachinesPair>;
export const MachinesPairAccepted = CommandAccepted(
  z.object({ machine: Machine.nullable(), pairing: MachinePairing.nullable() }),
);
export type MachinesPairAccepted = z.infer<typeof MachinesPairAccepted>;

/** `machines.cancelPairing`: stops a pairing, or drops one that ended without a machine. */
export const MachinesCancelPairing = CommandBase.extend({ pairingId: MachinePairingId });
export type MachinesCancelPairing = z.infer<typeof MachinesCancelPairing>;
export const MachinesCancelPairingAccepted = CommandAccepted(z.object({}));
export type MachinesCancelPairingAccepted = z.infer<typeof MachinesCancelPairingAccepted>;

export const MachinesRename = CommandBase.extend({ id: MachineId, label: MachineLabel });
export type MachinesRename = z.infer<typeof MachinesRename>;
export const MachinesRenameAccepted = CommandAccepted(z.object({ machine: Machine }));
export type MachinesRenameAccepted = z.infer<typeof MachinesRenameAccepted>;

/** `machines.reconnect`: try now; starts a link that was switched off again. */
export const MachinesReconnect = CommandBase.extend({ id: MachineId });
export type MachinesReconnect = z.infer<typeof MachinesReconnect>;
export const MachinesReconnectAccepted = CommandAccepted(z.object({ machine: Machine }));
export type MachinesReconnectAccepted = z.infer<typeof MachinesReconnectAccepted>;

/** `machines.remove`. `revoked` false: revoke this hub's device on the other hub by hand. */
export const MachinesRemove = CommandBase.extend({ id: MachineId });
export type MachinesRemove = z.infer<typeof MachinesRemove>;
export const MachinesRemoveAccepted = CommandAccepted(z.object({ revoked: z.boolean() }));
export type MachinesRemoveAccepted = z.infer<typeof MachinesRemoveAccepted>;

/** `push.subscribe`: stores this device's subscription, replacing any previous one (AD-75). */
export const PushSubscribe = CommandBase.extend({
  subscription: PushSubscriptionIn,
});
export type PushSubscribe = z.infer<typeof PushSubscribe>;
export const PushSubscribeAccepted = CommandAccepted(z.object({}));
export type PushSubscribeAccepted = z.infer<typeof PushSubscribeAccepted>;

/** `push.unsubscribe`: deletes this device's subscription. */
export const PushUnsubscribe = CommandBase;
export type PushUnsubscribe = z.infer<typeof PushUnsubscribe>;
export const PushUnsubscribeAccepted = CommandAccepted(z.object({}));
export type PushUnsubscribeAccepted = z.infer<typeof PushUnsubscribeAccepted>;

/** `push.test`: one `t: test` push to the calling device; one attempt, no retry. */
export const PushTest = CommandBase;
export type PushTest = z.infer<typeof PushTest>;
export const PushTestAccepted = CommandAccepted(z.object({ delivered: z.boolean() }));
export type PushTestAccepted = z.infer<typeof PushTestAccepted>;

/**
 * `projects.register`. `path` is absolute (POSIX or a Windows drive path) or `~`-prefixed (any other shape is 400
 * `bad_request`; a shape of the other OS is refused by the core as `path_not_found`); the core stores its realpath. `name` defaults to the realpath's basename.
 * `color` is a plain string here so a malformed value reaches the core and is rejected with
 * `color_invalid`; without it the core picks the palette colour (AD-34).
 */
export const ProjectsRegister = CommandBase.extend({
  path: z.string().regex(/^(?:\/|[A-Za-z]:[\\/]|~$|~[\\/])/),
  name: ProjectName.optional(),
  color: z.string().optional(),
  /** E05 (AD-93): the slime shape; omitted means `dome`. */
  shape: SlimeShape.optional(),
});
export type ProjectsRegister = z.infer<typeof ProjectsRegister>;
export const ProjectsRegisterAccepted = CommandAccepted(z.object({ project: Project }));
export type ProjectsRegisterAccepted = z.infer<typeof ProjectsRegisterAccepted>;

/**
 * `machines.registerProject` (FB-104, a person's device): registers a folder of the computer of
 * machine `id` as a project there. `path` is that computer's and is only a string here; that hub
 * decides. Rejections: `machine_not_found` 404, `right_missing` 403, `unknown_outcome` 502, and
 * the ones of `projects.register`.
 */
export const MachinesRegisterProject = CommandBase.extend({
  id: MachineId,
  path: z
    .string()
    .max(4096)
    .regex(/^(?:\/|[A-Za-z]:[\\/]|~$|~[\\/])/),
  name: ProjectName.optional(),
  color: z.string().optional(),
  shape: SlimeShape.optional(),
});
export type MachinesRegisterProject = z.infer<typeof MachinesRegisterProject>;
export const MachinesRegisterProjectAccepted = CommandAccepted(z.object({ project: Project }));
export type MachinesRegisterProjectAccepted = z.infer<typeof MachinesRegisterProjectAccepted>;

/**
 * `machines.requestRights` (FB-104, a person's device): asks the user of machine `id` for rights
 * there. Nothing changes here. Rejections: `machine_not_found` 404, `machine_unreachable` 502,
 * `machine_outdated` 409, `rate_limited` 429.
 */
export const MachinesRequestRights = CommandBase.extend({
  id: MachineId,
  rights: DeviceRights.min(1),
});
export type MachinesRequestRights = z.infer<typeof MachinesRequestRights>;
export const MachinesRequestRightsAccepted = CommandAccepted(z.object({}));
export type MachinesRequestRightsAccepted = z.infer<typeof MachinesRequestRightsAccepted>;

/**
 * `machines.open` (FB-116, a person's device): where to open the page of machine `id` at `path`
 * (default `/`). When that hub lets this one, `url` carries a one-time code that pairs the
 * browser there; else it is the plain page. Never stored. Rejections: `machine_not_found` 404,
 * `machine_unreachable` 409 (no address a page can be opened at).
 */
export const MachinesOpen = CommandBase.extend({
  id: MachineId,
  path: z.string().max(2048).optional(),
});
export type MachinesOpen = z.infer<typeof MachinesOpen>;
export const MachinesOpenAccepted = CommandAccepted(z.object({ url: z.string() }));
export type MachinesOpenAccepted = z.infer<typeof MachinesOpenAccepted>;

/**
 * `projects.update`: rename, recolour (any upper-case `#RRGGBB`) and/or reshape (E05, AD-93);
 * at least one field.
 */
export const ProjectsUpdate = CommandBase.extend({
  projectId: z.string(),
  name: ProjectName.optional(),
  color: z.string().optional(),
  shape: SlimeShape.optional(),
  /** FB-50: replaces the list; the core validates and normalises it (`ignored_folders_invalid`). */
  ignoredFolders: z.array(z.string()).optional(),
  /** FB-50: ms or null (never); the core checks the bounds (`sleep_sweep_invalid`). */
  sleepSweepMs: z.number().int().nullable().optional(),
  groupAsleep: z.boolean().optional(),
}).refine(
  (body) =>
    body.name !== undefined ||
    body.color !== undefined ||
    body.shape !== undefined ||
    body.ignoredFolders !== undefined ||
    body.sleepSweepMs !== undefined ||
    body.groupAsleep !== undefined,
  { message: "at least one field is required" },
);
export type ProjectsUpdate = z.infer<typeof ProjectsUpdate>;
export const ProjectsUpdateAccepted = CommandAccepted(z.object({ project: Project }));
export type ProjectsUpdateAccepted = z.infer<typeof ProjectsUpdateAccepted>;

/** `projects.setActive` (FB-18): switch a project active or inactive; announced by `project.updated`. */
export const ProjectsSetActive = CommandBase.extend({
  projectId: z.string(),
  active: z.boolean(),
});
export type ProjectsSetActive = z.infer<typeof ProjectsSetActive>;
export const ProjectsSetActiveAccepted = CommandAccepted(z.object({ project: Project }));
export type ProjectsSetActiveAccepted = z.infer<typeof ProjectsSetActiveAccepted>;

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

/**
 * `sessions.restore` (FB-90): clears the hub's removal flag of a session the core holds, live or
 * not ("Повернути в список"); it comes back as `session.added`. Idempotent; an unknown session is
 * 404 `session_not_found`. A not-live session also restarts its window and sleep clocks.
 */
export const SessionsRestore = CommandBase.extend({
  sessionId: z.string(),
});
export type SessionsRestore = z.infer<typeof SessionsRestore>;
export const SessionsRestoreAccepted = CommandAccepted(z.object({}));
export type SessionsRestoreAccepted = z.infer<typeof SessionsRestoreAccepted>;

/**
 * `sessions.markSeen` (FB-26): a hub client shows the session's conversation while visible, so
 * the update that ended at `turnEndAt` (the session's `unseenTurnEndAt`) has been seen. Idempotent
 * and monotonic: the seen point never moves backwards, and a time later than the session's
 * latest turn end counts as that turn end. An unknown session is 404 `session_not_found`. The
 * change reaches every client as `session.updated`.
 */
export const SessionsMarkSeen = CommandBase.extend({
  sessionId: z.string(),
  turnEndAt: Time,
});
export type SessionsMarkSeen = z.infer<typeof SessionsMarkSeen>;
export const SessionsMarkSeenAccepted = CommandAccepted(z.object({}));
export type SessionsMarkSeenAccepted = z.infer<typeof SessionsMarkSeenAccepted>;

/**
 * `sessions.rename` (FB-57): sets the hub's own title of a session, the top of the title
 * precedence; null (or a title that is empty after trimming) clears it and Claude's title
 * applies again. The core trims the title and refuses one over 120 characters or with a control
 * character (400 `title_invalid`); an unknown session is 404 `session_not_found`. The title
 * is kept by the hub only: nothing is written into the agent's files. The change reaches every
 * client as `session.updated` (`title` and `hubTitle`).
 */
export const SessionsRename = CommandBase.extend({
  sessionId: z.string(),
  title: z.string().max(1000).nullable(),
});
export type SessionsRename = z.infer<typeof SessionsRename>;
export const SessionsRenameAccepted = CommandAccepted(z.object({}));
export type SessionsRenameAccepted = z.infer<typeof SessionsRenameAccepted>;

/**
 * `sessions.removeAsleep` (FB-13): the `sessions.remove` flag on every not-live asleep or
 * ended session of one project. Live sessions are never touched. `removed` counts the
 * sessions newly flagged by this call.
 */
export const SessionsRemoveAsleep = CommandBase.extend({
  projectId: z.string(),
});
export type SessionsRemoveAsleep = z.infer<typeof SessionsRemoveAsleep>;
export const SessionsRemoveAsleepAccepted = CommandAccepted(
  z.object({ removed: z.number().int().min(0) }),
);
export type SessionsRemoveAsleepAccepted = z.infer<typeof SessionsRemoveAsleepAccepted>;

/**
 * `sessions.launch` (AD-41): starts a session host at the registered project's root with
 * `prompt` as the first message. Accepted once the host is ready, took the first message and
 * the first turn started (at most `launchTimeoutMs`); `session.added` (origin hub, holder host)
 * follows on the event stream. Rejections: `project_not_found` 404, `bad_request` 400
 * (`bypassPermissions` without config `allowBypassLaunch`), `host_limit_reached` 409,
 * `launch_failed` 502 with `details.stage` (`spawn`, `init` or `timeout`).
 *
 * FB-49 (additive): `provider` picks the agent (absent = the only launch candidate; ambiguous is
 * 400 `bad_request` with `details.reason: provider_required`); `options` carries the launch option
 * descriptors' values. `permissionMode` stays as an alias of `options.permissions`. Launch
 * candidates: `GET /api/v1/projects/{id}/launch`; models: `GET /api/v1/projects/{id}/models?provider=`.
 */
export const SessionsLaunch = CommandBase.extend({
  projectId: z.string(),
  prompt: z.string().max(MESSAGE_TEXT_MAX),
  /** FB-62: staged or bound uploads of the first message. */
  attachments: MessageAttachments.optional(),
  /** Custom session title, given to the CLI at start; the hub keeps it. */
  title: z.string().max(200).optional(),
  permissionMode: PermissionMode.optional(),
  /** FB-49: provider id (same rule as the plugin id). */
  provider: z
    .string()
    .regex(/^[a-z][a-z0-9-]{0,31}$/)
    .optional(),
  /** FB-49: option values by descriptor id. */
  options: LaunchOptions.optional(),
  /** Model alias or id; default = the user's settings. */
  model: z.string().max(100).optional(),
  /** FB-68: reasoning effort; default = Claude Code's own for the model. */
  effort: EffortLevel.optional(),
  /**
   * FB-95: the user trusts the project's folder; kept by the hub, so it is asked once. Without it
   * the first launch in a folder the agent asks about is refused `folder_trust_required` 409.
   */
  trustFolder: z.boolean().optional(),
}).refine((body) => needsTextOrFiles(body.prompt, body.attachments), {
  message: TEXT_OR_FILES,
  path: ["prompt"],
});
export type SessionsLaunch = z.infer<typeof SessionsLaunch>;
export const SessionsLaunchAccepted = CommandAccepted(
  z.object({ sessionId: z.string(), session: Session }),
);
export type SessionsLaunchAccepted = z.infer<typeof SessionsLaunchAccepted>;

/**
 * `sessions.sendMessage` (AD-40): routed by holder. Accepted means the channel took the text
 * (exactly what the user typed), not that a turn finished. Rejections: `session_not_found`
 * 404, `session_not_live` and `channel_busy` 409, `unsupported` 422 (`details.reason`),
 * `channel_failed` 502.
 */
export const SessionsSendMessage = CommandBase.extend({
  sessionId: z.string(),
  text: z.string().max(MESSAGE_TEXT_MAX),
  /** FB-62: uploads that go with the text. */
  attachments: MessageAttachments.optional(),
}).refine((body) => needsTextOrFiles(body.text, body.attachments), {
  message: TEXT_OR_FILES,
  path: ["text"],
});
export type SessionsSendMessage = z.infer<typeof SessionsSendMessage>;
export const SessionsSendMessageAccepted = CommandAccepted(SendResult);
export type SessionsSendMessageAccepted = z.infer<typeof SessionsSendMessageAccepted>;

/**
 * `sessions.interrupt`: stops the running turn. Rejections as `sendMessage`, plus
 * `session_not_working` 409 when the session is neither working nor waiting.
 */
export const SessionsInterrupt = CommandBase.extend({
  sessionId: z.string(),
});
export type SessionsInterrupt = z.infer<typeof SessionsInterrupt>;
export const SessionsInterruptAccepted = CommandAccepted(SendResult);
export type SessionsInterruptAccepted = z.infer<typeof SessionsInterruptAccepted>;

/**
 * `sessions.stop`: ends a hub-held session's host (it closes the agent's input and exits); the
 * session becomes asleep. Only for holder host (`not_hub_held` 409 otherwise); never kills
 * other processes. `interrupt` (default true) interrupts a running turn first. 502
 * `channel_failed`: the host is unreachable (its link is down) or failed the stop.
 */
export const SessionsStop = CommandBase.extend({
  sessionId: z.string(),
  interrupt: z.boolean().optional(),
});
export type SessionsStop = z.infer<typeof SessionsStop>;
export const SessionsStopAccepted = CommandAccepted(z.object({}));
export type SessionsStopAccepted = z.infer<typeof SessionsStopAccepted>;

/**
 * `sessions.continue` (AD-42): continues an asleep or ended session in a new session host with
 * the SDK `resume`, in the session's recorded working directory, with `text` as the first
 * message. Only when nothing live holds it (checked in one step): no live process in the
 * roster, no Swttch registry entry, no live host socket and no launch or continue in flight.
 * The session keeps its id and origin; holder becomes `host`. Accepted as a launch is (ready,
 * first message taken, turn started, within `launchTimeoutMs`). Rejections:
 * `session_not_found` 404 (unknown id, or its cwd no longer under a registered root),
 * `transcript_unavailable` 404, `session_live` 409 (`details.holder`: `none`, `plugin` or
 * `host`), `host_limit_reached` 409, `bad_request` 400 (`bypassPermissions` without config
 * `allowBypassLaunch`), `launch_failed` 502 with `details.stage`.
 *
 * `takeOver: true` (FB-7 part 2): for an idle session an IDE plugin (Swttch 0.39.x) holds, the
 * core first asks the plugin to release it (route `release`, no interrupt), waits until its CLI
 * is gone, then continues as above. On any other session it changes nothing. Extra rejections:
 * `channel_busy` 409 (`details.reason`: `turn_running` or `take_over_in_progress`),
 * `unsupported` 422 (`details.reason`: `release_not_offered`), `channel_failed` 502
 * (`details.stage`: `release` with `status` or `reason` `timeout`/`refused`, or `exit`). The
 * session stays with the plugin on each of them.
 */
export const SessionsContinue = CommandBase.extend({
  sessionId: z.string(),
  text: z.string().max(MESSAGE_TEXT_MAX),
  /** FB-62: uploads that go with the text. */
  attachments: MessageAttachments.optional(),
  permissionMode: PermissionMode.optional(),
  /** FB-49: option values by descriptor id (`permissionMode` is an alias of `options.permissions`). */
  options: LaunchOptions.optional(),
  takeOver: z.boolean().optional(),
  /** FB-72: model alias or id for the continued run (default: the one the transcript recorded). */
  model: z.string().min(1).max(100).optional(),
  /** FB-72: effort for the continued run; the hub stores it and re-applies it on every continue. */
  effort: EffortLevel.optional(),
}).refine((body) => needsTextOrFiles(body.text, body.attachments), {
  message: TEXT_OR_FILES,
  path: ["text"],
});
export type SessionsContinue = z.infer<typeof SessionsContinue>;
export const SessionsContinueAccepted = CommandAccepted(
  z.object({ sessionId: z.string(), session: Session }),
);
export type SessionsContinueAccepted = z.infer<typeof SessionsContinueAccepted>;

/**
 * `subagents.askStatus` (E04 AD-66): sends the fixed watchdog text to the parent session of a
 * silent or flagged background subagent. Accepted result as `sessions.sendMessage`. Rejections:
 * `subagent_not_found` 404, `session_not_live` and `channel_busy` 409, `ask_not_possible` 422
 * (`details.reason` an `AskReason`, with `no_message_channel` also `details.steerReason`),
 * `channel_failed` 502.
 */
export const SubagentsAskStatus = CommandBase.extend({
  sessionId: z.string(),
  agentId: z.string(),
});
export type SubagentsAskStatus = z.infer<typeof SubagentsAskStatus>;
export const SubagentsAskStatusAccepted = CommandAccepted(SendResult);
export type SubagentsAskStatusAccepted = z.infer<typeof SubagentsAskStatusAccepted>;

/**
 * `subagents.markFalseAlarm` (E04 AD-67): marks a flagged silence episode a false alarm, or
 * undoes the mark. Idempotent per episode and value. Accepted result `{episodeId, falseAlarm}`.
 * Rejections: `subagent_not_found` 404, `episode_not_flagged` 409.
 */
export const SubagentsMarkFalseAlarm = CommandBase.extend({
  sessionId: z.string(),
  agentId: z.string(),
  episodeId: z.string().regex(/^epi_[0-9A-HJKMNP-TV-Z]{26}$/),
  falseAlarm: z.boolean(),
});
export type SubagentsMarkFalseAlarm = z.infer<typeof SubagentsMarkFalseAlarm>;
export const SubagentsMarkFalseAlarmAccepted = CommandAccepted(
  z.object({ episodeId: z.string(), falseAlarm: z.boolean() }),
);
export type SubagentsMarkFalseAlarmAccepted = z.infer<typeof SubagentsMarkFalseAlarmAccepted>;

/**
 * `sessions.setModel` (FB-72): switches the model and/or the reasoning effort of a live session
 * without a turn, also mid-turn. At least one of `model` / `effort` must be present; `null` means
 * "back to the project default" (the core resolves it to an explicit value, so the agent really
 * falls back). Hosted sessions only (`steer.model` / `steer.effort`). The accepted result carries
 * the applied values (the host reports them) and the session's wire form. Rejections:
 * `session_not_found` 404, `session_not_live` 409, `unsupported` 422 (`details.reason`:
 * `plugin_no_set_model`, `plugin_no_effort`, `terminal_session`, `watch_only`, `host_too_old`,
 * ...), `bad_request` 400 (unknown model or an effort the model does not offer),
 * `channel_failed` 502.
 */
export const SessionsSetModel = CommandBase.extend({
  sessionId: z.string(),
  model: z.string().min(1).max(100).nullable().optional(),
  effort: EffortLevel.nullable().optional(),
}).refine((body) => body.model !== undefined || body.effort !== undefined, {
  message: "model or effort must be given",
  path: ["model"],
});
export type SessionsSetModel = z.infer<typeof SessionsSetModel>;
export const SessionsSetModelAccepted = CommandAccepted(
  z.object({
    model: z.object({ value: z.string(), displayName: z.string() }).nullable(),
    effort: EffortLevel.nullable(),
    session: Session,
  }),
);
export type SessionsSetModelAccepted = z.infer<typeof SessionsSetModelAccepted>;

/**
 * `sessions.setPermissionMode` (FB-110): switches the permission mode of a live session without a
 * turn, also mid-turn; a request already waiting stays open. Where `steer.permissionMode` is true.
 * The accepted result carries the mode in effect (the agent may apply another one than asked),
 * null when the switch was taken but the agent did not say which mode is in effect (the session
 * reads unknown until it does), and the session's wire form. Rejections: `session_not_found` 404, `session_not_live`
 * 409, `unsupported` 422 (`details.reason` as `steer.permissionModeReason`), `bad_request` 400
 * (`bypassPermissions`, unless the hub launched the session in it; a mode the agent does not
 * accept), `channel_failed` 502.
 */
export const SessionsSetPermissionMode = CommandBase.extend({
  sessionId: z.string(),
  mode: PermissionMode,
});
export type SessionsSetPermissionMode = z.infer<typeof SessionsSetPermissionMode>;
export const SessionsSetPermissionModeAccepted = CommandAccepted(
  z.object({ permissionMode: z.string().nullable(), session: Session }),
);
export type SessionsSetPermissionModeAccepted = z.infer<typeof SessionsSetPermissionModeAccepted>;

/**
 * `providers.refreshUsage` (FB-49, AD-113): asks the plugin for fresh usage limits
 * (op `usage.refresh`); at most once per 30 s per plugin, later calls get the cached value.
 * Result `{usage}`: null when the plugin has none. `GET /api/v1/providers/{id}/usage` reads the
 * last snapshot (404 when none).
 */
export const ProvidersRefreshUsage = CommandBase.extend({
  provider: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
});
export type ProvidersRefreshUsage = z.infer<typeof ProvidersRefreshUsage>;
export const ProvidersRefreshUsageAccepted = CommandAccepted(
  z.object({ usage: UsageSnapshot.nullable() }),
);
export type ProvidersRefreshUsageAccepted = z.infer<typeof ProvidersRefreshUsageAccepted>;

/**
 * FB-64 `updates.check`: looks for a newer version now. 422 `unsupported` in a checkout. Answers
 * when the check itself is done; a download that follows goes on (state `downloading`, then
 * `updates.changed`).
 */
export const UpdatesCheck = CommandBase;
export type UpdatesCheck = z.infer<typeof UpdatesCheck>;
export const UpdatesCheckAccepted = CommandAccepted(z.object({ updates: UpdateStatus }));
export type UpdatesCheckAccepted = z.infer<typeof UpdatesCheckAccepted>;

/**
 * FB-64 `updates.install`: installs the version that is `ready` (`version` guards against another
 * one having come meanwhile: 409 `update_changed`). 409 `update_settings_consent` when it changes
 * settings and `acceptSettings` is not true. Accepted means it was taken: the core restarts, and
 * the result is read from `GET /api/v1/updates` afterwards.
 */
export const UpdatesInstall = CommandBase.extend({
  version: z.string().max(64),
  acceptSettings: z.boolean().optional(),
});
export type UpdatesInstall = z.infer<typeof UpdatesInstall>;
export const UpdatesInstallAccepted = CommandAccepted(z.object({ updates: UpdateStatus }));
export type UpdatesInstallAccepted = z.infer<typeof UpdatesInstallAccepted>;

/**
 * FB-64 `updates.rollback`: back to the previous version. 409 `update_settings_consent` when
 * `previous.settingsChanged` and no `acceptSettings`. 409 `update_data_loss` when that
 * restores an older database and `acceptDataLoss` is not true.
 */
export const UpdatesRollback = CommandBase.extend({
  version: z.string().max(64),
  acceptDataLoss: z.boolean().optional(),
  /** Needed (409 `update_settings_consent`) when `previous.settingsChanged` is true. */
  acceptSettings: z.boolean().optional(),
});
export type UpdatesRollback = z.infer<typeof UpdatesRollback>;
export const UpdatesRollbackAccepted = CommandAccepted(z.object({ updates: UpdateStatus }));
export type UpdatesRollbackAccepted = z.infer<typeof UpdatesRollbackAccepted>;

/**
 * `updates.configure` (FB-108): whether a downloaded version installs itself while nobody uses
 * the hub. Kept in `config.json` (`updates.autoInstall`) and applied at once. 422 `unsupported`
 * in a checkout.
 */
export const UpdatesConfigure = CommandBase.extend({
  autoInstall: z.boolean(),
});
export type UpdatesConfigure = z.infer<typeof UpdatesConfigure>;
export const UpdatesConfigureAccepted = CommandAccepted(z.object({ updates: UpdateStatus }));
export type UpdatesConfigureAccepted = z.infer<typeof UpdatesConfigureAccepted>;

/**
 * `hub.configure` (FB-126): this computer's name, 1 to 64 characters after trimming, without
 * control characters; empty: the system's host name. Kept in `config.json` (`deviceName`).
 */
export const HubConfigure = CommandBase.extend({
  deviceName: z
    .string()
    .trim()
    .max(64)
    .regex(/^\P{Cc}*$/u),
});
export type HubConfigure = z.infer<typeof HubConfigure>;
export const HubConfigureAccepted = CommandAccepted(
  z.object({ deviceName: z.string(), deviceNameCustom: z.boolean() }),
);
export type HubConfigureAccepted = z.infer<typeof HubConfigureAccepted>;
