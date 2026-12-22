/**
 * `@agent-hub/client`: sign-in, requests and live data of an agent-hub core, for an interface of
 * one's own. No React, no DOM, no texts.
 */

/** The types of the data itself: projects, sessions, events, items and the rest. */
export type * from "@agent-hub/contract";
export { ErrorCodes } from "@agent-hub/contract";
export { type DeviceAuthApi, deviceAuthApi } from "./auth-api.ts";
export {
  ApiError,
  COMMAND_RETRIES,
  NetworkError,
  newCommandId,
  type RequestOptions,
  requestJson,
  sendCommand,
  type Transport,
  toApiError,
} from "./client.ts";
export {
  appendNew,
  type ConversationDeps,
  type ConversationPhase,
  type ConversationSocket,
  type ConversationState,
  ConversationStore,
  JUMP_PAGE_LIMIT,
  type LoadUntilResult,
} from "./conversation.ts";
export {
  type DeviceRecord,
  type DeviceStore,
  indexedDbStore,
  memoryStore,
  runDeviceTransaction,
} from "./device-store.ts";
export {
  EventSocket,
  type EventSocketOptions,
  type ResumePosition,
  type SocketSession,
  type SocketStatus,
  STALE_AFTER_MS,
  STALE_GRACE_MS,
} from "./events.ts";
export {
  type Compatibility,
  type Connection,
  createHub,
  type Hub,
  type HubAuth,
  type HubConversation,
  type HubOptions,
  type HubRoster,
  type HubRosterState,
} from "./hub.ts";
export { getCommandOutcome, isUnsettled, OUTCOME_TIMEOUT_MS } from "./outcomes.ts";
export {
  BARE_PROVIDER,
  type CapabilityPath,
  can,
  DEFAULT_PROVIDER_ID,
  providerOf,
  providerText,
} from "./providers.ts";
export { sendAcrossDrops } from "./resend.ts";
export {
  type Banner,
  bannerOf,
  RESOLVED_KEEP,
  type RosterDeps,
  type RosterPhase,
  type RosterSocket,
  type RosterState,
  RosterStore,
} from "./roster.ts";
export {
  type CallOptions,
  type CommandArgs,
  type CommandInput,
  type CommandOptions,
  type CommandResult,
  commandIdOf,
  type RequestArgs,
  type RequestInput,
  type RequestKey,
  type RouteResult,
} from "./routes.ts";
export {
  type AuthState,
  DeviceSession,
  type DeviceSessionDeps,
  NotPairedError,
  TOKEN_REFRESH_MS,
} from "./session.ts";
export {
  type OnUnknown,
  readEventData,
  readTolerant,
  type Schema,
  type UnknownValue,
} from "./tolerant.ts";
export { ConversationPageSchema, tolerantItems } from "./tolerant-items.ts";
export { CLIENT_VERSION } from "./version.ts";
