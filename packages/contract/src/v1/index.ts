import { z } from "zod";
import {
  CommandAccepted,
  CommandBase,
  CommandRejected,
  DevicesCreatePairingCode,
  DevicesCreatePairingCodeAccepted,
  DevicesRevoke,
  DevicesRevokeAccepted,
  ProjectsRegister,
  ProjectsRegisterAccepted,
  ProjectsRemove,
  ProjectsRemoveAccepted,
  ProjectsUpdate,
  ProjectsUpdateAccepted,
  SessionsRemove,
  SessionsRemoveAccepted,
} from "./commands.ts";
import { CommandId, DeviceId, Time } from "./common.ts";
import {
  AuthChallengeRequest,
  AuthChallengeResponse,
  AuthTokenRequest,
  AuthTokenResponse,
  Device,
  DevicesList,
  PairingCode,
  PairRequest,
  PairResponse,
  PublicKeyJwk,
} from "./devices.ts";
import { ErrorBody, ErrorEnvelope } from "./errors.ts";
import {
  ClientFrame,
  ControlFrame,
  DevicePairedData,
  DeviceRevokedData,
  EventEnvelope,
  HealthUpdatedData,
  ProjectRegisteredData,
  ProjectRemovedData,
  ProjectUpdatedData,
  SessionAddedData,
  SessionRemovedData,
  SessionUpdatedData,
} from "./events.ts";
import { Meta } from "./meta.ts";
import { FreshnessRow, WeeklyMetrics } from "./metrics.ts";
import { Color, Project, ProjectId } from "./projects.ts";
import {
  Activity,
  ActivityKind,
  EndReason,
  Health,
  Holder,
  Origin,
  ProjectHistory,
  Session,
  SessionHistoryItem,
  SessionState,
} from "./sessions.ts";
import { Snapshot } from "./snapshot.ts";

export { AdminPairingCode, AdminStatus } from "./admin.ts";
export {
  CommandAccepted,
  CommandBase,
  type CommandName,
  CommandNames,
  CommandRejected,
  DevicesCreatePairingCode,
  DevicesCreatePairingCodeAccepted,
  DevicesRevoke,
  DevicesRevokeAccepted,
  ProjectsRegister,
  ProjectsRegisterAccepted,
  ProjectsRemove,
  ProjectsRemoveAccepted,
  ProjectsUpdate,
  ProjectsUpdateAccepted,
  SessionsRemove,
  SessionsRemoveAccepted,
} from "./commands.ts";
export { CommandId, DeviceId, Time, toTime } from "./common.ts";
export {
  AuthChallengeRequest,
  AuthChallengeResponse,
  AuthTokenRequest,
  AuthTokenResponse,
  authChallengeMessage,
  Device,
  DeviceName,
  DevicesList,
  PairingCode,
  PairRequest,
  PairResponse,
  PublicKeyJwk,
} from "./devices.ts";
export { ErrorBody, type ErrorCode, ErrorCodes, ErrorEnvelope } from "./errors.ts";
export {
  AuthFrame,
  ClientFrame,
  type CloseCode,
  CloseCodes,
  ControlFrame,
  DevicePairedData,
  DeviceRevokedData,
  EventEnvelope,
  type EventType,
  EventTypes,
  HealthUpdatedData,
  ProjectRegisteredData,
  ProjectRemovedData,
  ProjectUpdatedData,
  ReadyFrame,
  ResyncFrame,
  SessionAddedData,
  SessionRemovedData,
  SessionUpdatedData,
} from "./events.ts";
export { Epoch, Meta } from "./meta.ts";
export {
  FreshnessRow,
  ISO_WEEK_PATTERN,
  LoadHour,
  ReconcileTiming,
  WaitsByWaitingFor,
  WeeklyMetrics,
} from "./metrics.ts";
export { Color, PALETTE, Project, ProjectId, ProjectName } from "./projects.ts";
export {
  Activity,
  ActivityKind,
  DEFAULT_HEALTH,
  EndReason,
  Health,
  HISTORY_LIMIT,
  Holder,
  Origin,
  ProjectHistory,
  Session,
  SessionHistoryItem,
  SessionState,
} from "./sessions.ts";
export { Snapshot } from "./snapshot.ts";

/** API version served under `/api/v1` and reported by `GET /api/meta`. */
export const API_VERSION = 1;

/**
 * Every named v1 schema. `schema/v1.json` is generated from this map, and
 * `contract:check` rejects any non-additive change to it. The admin socket shapes
 * (`AdminStatus`, `AdminPairingCode`) are deliberately not listed: they are not API v1.
 */
export const v1Schemas = {
  Meta,
  ErrorBody,
  ErrorEnvelope,
  Time,
  DeviceId,
  CommandId,
  PublicKeyJwk,
  Device,
  PairingCode,
  PairRequest,
  PairResponse,
  AuthChallengeRequest,
  AuthChallengeResponse,
  AuthTokenRequest,
  AuthTokenResponse,
  DevicesList,
  CommandBase,
  CommandAccepted: CommandAccepted(z.record(z.string(), z.unknown())),
  CommandRejected,
  DevicesCreatePairingCode,
  DevicesCreatePairingCodeAccepted,
  DevicesRevoke,
  DevicesRevokeAccepted,
  EventEnvelope,
  DevicePairedData,
  DeviceRevokedData,
  ClientFrame,
  ControlFrame,
  Color,
  ProjectId,
  Project,
  SessionState,
  ActivityKind,
  Origin,
  Holder,
  EndReason,
  Activity,
  Session,
  Health,
  Snapshot,
  ProjectsRegister,
  ProjectsRegisterAccepted,
  ProjectsUpdate,
  ProjectsUpdateAccepted,
  ProjectsRemove,
  ProjectsRemoveAccepted,
  ProjectRegisteredData,
  ProjectUpdatedData,
  ProjectRemovedData,
  SessionRemovedData,
  SessionAddedData,
  SessionUpdatedData,
  HealthUpdatedData,
  SessionHistoryItem,
  ProjectHistory,
  SessionsRemove,
  SessionsRemoveAccepted,
  FreshnessRow,
  WeeklyMetrics,
};
