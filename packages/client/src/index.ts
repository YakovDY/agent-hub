/**
 * `@agent-hub/client`: sign-in, requests and live data of an agent-hub core, for an interface of
 * one's own. No React, no DOM, no texts.
 */

export { type DeviceAuthApi, deviceAuthApi } from "./auth-api.ts";
export {
  ApiError,
  COMMAND_RETRIES,
  NetworkError,
  newCommandId,
  type RequestOptions,
  requestJson,
  type Schema,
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
  type AuthState,
  DeviceSession,
  type DeviceSessionDeps,
  NotPairedError,
  TOKEN_REFRESH_MS,
} from "./session.ts";
export { tolerantItems } from "./tolerant-items.ts";
