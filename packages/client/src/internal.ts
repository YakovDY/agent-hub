/**
 * The pieces `createHub` is wired from, for our own web client, which wires them itself. No
 * promise: an interface of one's own uses `@agent-hub/client` only.
 */
export { deviceAuthApi } from "./auth-api.ts";
export {
  COMMAND_RETRIES,
  type RequestOptions,
  requestJson,
  type Schema,
  sendCommand,
  toApiError,
} from "./client.ts";
export {
  appendNew,
  type ConversationDeps,
  type ConversationSocket,
  ConversationStore,
  JUMP_PAGE_LIMIT,
  type LoadUntilResult,
} from "./conversation.ts";
export { runDeviceTransaction } from "./device-store.ts";
export {
  EventSocket,
  type EventSocketOptions,
  type ResumePosition,
  type SocketSession,
  type SocketStatus,
  STALE_AFTER_MS,
  STALE_GRACE_MS,
} from "./events.ts";
export { getCommandOutcome, OUTCOME_TIMEOUT_MS } from "./outcomes.ts";
export { BARE_PROVIDER } from "./providers.ts";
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
export { DeviceSession, type DeviceSessionDeps, TOKEN_REFRESH_MS } from "./session.ts";
export { readEventData, readTolerant } from "./tolerant.ts";
export { ConversationPageSchema, tolerantItems } from "./tolerant-items.ts";
