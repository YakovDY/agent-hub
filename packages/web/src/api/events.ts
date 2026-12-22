// The event socket lives in `@agent-hub/client`; this path stays for the client's own files.
export {
  EventSocket,
  type EventSocketOptions,
  type ResumePosition,
  type SocketSession,
  type SocketStatus,
  STALE_AFTER_MS,
  STALE_GRACE_MS,
} from "@agent-hub/client/internal";
