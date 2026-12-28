import { z } from "zod";
import { Time } from "./common.ts";
import { Device } from "./devices.ts";
import { Epoch } from "./meta.ts";
import { Project } from "./projects.ts";
import { Health, Session } from "./sessions.ts";
import { SubscribeFrame, UnsubscribeFrame } from "./steer.ts";

/** Event frame on `GET /api/v1/events` (AD-11, AD-31). `seq` is +1 per event within an epoch. */
export const EventEnvelope = z.object({
  epoch: Epoch,
  seq: z.number().int().min(1),
  type: z.string(),
  at: Time,
  data: z.record(z.string(), z.unknown()),
});
export type EventEnvelope = z.infer<typeof EventEnvelope>;

export const EventTypes = {
  devicePaired: "device.paired",
  deviceRevoked: "device.revoked",
  deviceUpdated: "device.updated",
  // FB-99: data `PairRequestList`, sent to a person's devices only.
  pairRequestsChanged: "pairRequests.changed",
  // FB-83: data `MachineList`, sent to a person's devices only.
  machinesChanged: "machines.changed",
  projectRegistered: "project.registered",
  projectUpdated: "project.updated",
  projectRemoved: "project.removed",
  sessionAdded: "session.added",
  sessionUpdated: "session.updated",
  sessionRemoved: "session.removed",
  healthUpdated: "health.updated",
  // E03: data `{attention: AttentionSummary}` (AttentionEventData), summaries only (AD-51).
  attentionOpened: "attention.opened",
  attentionUpdated: "attention.updated",
  attentionResolved: "attention.resolved",
  // E02 story 6: data `{artifact: Artifact}` (ArtifactEventData), metadata only (AD-45).
  artifactShared: "artifact.shared",
  artifactUpdated: "artifact.updated",
  // E04: data `{subagent: SubagentSummary}` (SubagentEventData), metadata only (AD-69).
  subagentUpdated: "subagent.updated",
  // E04 story 4: data `{entry: WatchdogLogEntry}` (WatchdogLoggedEventData), AD-67.
  watchdogLogged: "watchdog.logged",
  // FB-24: data `{sessionId, fetchedAt}` (SessionCommandsChangedEventData); the list is never pushed.
  sessionCommandsChanged: "session.commands.changed",
  // FB-49: data `{provider: ProviderInfo}` (ProviderUpdatedData); state, capabilities, texts or notices changed.
  providerUpdated: "provider.updated",
  // FB-49 (AD-113): data `{provider, usage}` (ProviderUsageData); sequenced, no content.
  providerUsage: "provider.usage",
  updatesChanged: "updates.changed",
  // FB-126: data `HubUpdatedData`; the computer's name changed.
  hubUpdated: "hub.updated",
} as const;
export type EventType = (typeof EventTypes)[keyof typeof EventTypes];

/** `device.paired`: `device.current` is always false (broadcast). */
export const DevicePairedData = z.object({
  device: Device,
});
export type DevicePairedData = z.infer<typeof DevicePairedData>;

/** `device.updated`: a device's push state changed; carries the full device (`current` false). */
export const DeviceUpdatedData = z.object({
  device: Device,
});
export type DeviceUpdatedData = z.infer<typeof DeviceUpdatedData>;

export const DeviceRevokedData = z.object({
  deviceId: z.string(),
});
export type DeviceRevokedData = z.infer<typeof DeviceRevokedData>;

export const ProjectRegisteredData = z.object({
  project: Project,
});
export type ProjectRegisteredData = z.infer<typeof ProjectRegisteredData>;

/** `project.updated`: the full project after a rename, recolour or active switch. */
export const ProjectUpdatedData = z.object({
  project: Project,
});
export type ProjectUpdatedData = z.infer<typeof ProjectUpdatedData>;

/** `project.removed`: sent after one `session.removed {project_removed}` per roster session. */
export const ProjectRemovedData = z.object({
  projectId: z.string(),
});
export type ProjectRemovedData = z.infer<typeof ProjectRemovedData>;

/** `session.added`: a session entered the roster (discovered, or back in it). */
export const SessionAddedData = z.object({
  session: Session,
});
export type SessionAddedData = z.infer<typeof SessionAddedData>;

/** `session.updated`: a wire-visible field of a roster session changed; always the full object. */
export const SessionUpdatedData = z.object({
  session: Session,
});
export type SessionUpdatedData = z.infer<typeof SessionUpdatedData>;

/** `health.updated`: a `Health` field changed (the full health). */
export const HealthUpdatedData = z.object({
  health: Health,
});
export type HealthUpdatedData = z.infer<typeof HealthUpdatedData>;

/** `session.removed`: the session left the roster. */
export const SessionRemovedData = z.object({
  sessionId: z.string(),
  projectId: z.string(),
  reason: z.enum(["user", "project_removed", "aged_out"]),
});
export type SessionRemovedData = z.infer<typeof SessionRemovedData>;

/**
 * Client to core. The first frame, within 5 s of connect, is `auth`; later ping/pong and (E02)
 * `subscribe`/`unsubscribe`. New branches are appended (contract:check compares by index).
 */
export const AuthFrame = z.object({
  op: z.literal("auth"),
  token: z.string(),
  resume: z
    .object({
      epoch: z.string(),
      seq: z.number().int(),
    })
    .optional(),
});
export type AuthFrame = z.infer<typeof AuthFrame>;

export const ClientFrame = z.discriminatedUnion("op", [
  AuthFrame,
  z.object({ op: z.literal("ping") }),
  z.object({ op: z.literal("pong") }),
  SubscribeFrame,
  UnsubscribeFrame,
]);
export type ClientFrame = z.infer<typeof ClientFrame>;

/** Core to client, besides event envelopes. Control frames carry `op` and no sequence. */
export const ReadyFrame = z.object({
  op: z.literal("ready"),
  epoch: z.string(),
  seq: z.number().int(),
  replayed: z.number().int(),
});
export type ReadyFrame = z.infer<typeof ReadyFrame>;

export const ResyncFrame = z.object({
  op: z.literal("resync"),
  epoch: z.string(),
  seq: z.number().int(),
  reason: z.enum(["epoch_changed", "gap", "reconcile"]),
});
export type ResyncFrame = z.infer<typeof ResyncFrame>;

export const ControlFrame = z.discriminatedUnion("op", [
  ReadyFrame,
  ResyncFrame,
  z.object({ op: z.literal("ping") }),
  z.object({ op: z.literal("pong") }),
]);
export type ControlFrame = z.infer<typeof ControlFrame>;

/** WebSocket close codes of the event stream (AD-31). */
export const CloseCodes = {
  /** No valid token in the first frame, or the token reached its end: sign in again. */
  unauthenticated: 4401,
  /** The device was revoked. */
  revoked: 4403,
  /** No auth frame within 5 s, or no client frame for 60 s. */
  timeout: 4408,
  /** More than 1 MiB buffered for this client. */
  slowConsumer: 4429,
} as const;
export type CloseCode = (typeof CloseCodes)[keyof typeof CloseCodes];

/** `hub.updated` (FB-126). */
export const HubUpdatedData = z.object({
  deviceName: z.string().min(1).max(64),
  deviceNameCustom: z.boolean(),
});
export type HubUpdatedData = z.infer<typeof HubUpdatedData>;
