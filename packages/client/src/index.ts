/**
 * `@agent-hub/client`: sign-in, requests and live data of an agent-hub core, for an interface of
 * one's own. No React, no DOM, no texts. What is exported here stays; the pieces `createHub` is
 * wired from are in `internal.ts`, for our own web client, and may change.
 */

/** The types of the data itself: projects, sessions, events, items and the rest. */
export type * from "@agent-hub/contract";
export { ErrorCodes, visibleText } from "@agent-hub/contract";
export { ApiError, NetworkError, newCommandId } from "./client.ts";
export type { ConversationPhase, ConversationState } from "./conversation.ts";
export {
  type DeviceRecord,
  type DeviceStore,
  indexedDbStore,
  memoryStore,
} from "./device-store.ts";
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
  type HubView,
} from "./hub.ts";
export { type Attempt, type CommandOutcome, isUnsettled } from "./outcomes.ts";
export { type CapabilityPath, can, providerOf, providerText } from "./providers.ts";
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
export { type AuthState, NotPairedError } from "./session.ts";
export type { OnUnknown, UnknownValue } from "./tolerant.ts";
export { CLIENT_VERSION } from "./version.ts";
