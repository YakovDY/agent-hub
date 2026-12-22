import {
  ClientFrame,
  CloseCodes,
  type ControlFrame,
  type ConversationFrame,
  ErrorCodes,
  type EventEnvelope,
  MAX_SUBSCRIPTIONS_PER_SOCKET,
  type SubscriptionFrame,
} from "@agent-hub/contract";
import type { FastifyInstance } from "fastify";
import type { ConversationSubscriber } from "../domain/conversation-hub.ts";
import type { RegisteredSocket } from "./auth/state.ts";
import { eventAsCore, eventForCore, NOTHING_FOREIGN } from "./depth.ts";
import { ApiError } from "./errors.ts";
import { requireAllowedOrigin } from "./host-guard.ts";
import type { ApiContext } from "./server.ts";

/** Event socket timings (AD-31); tests inject short ones. */
export interface WsTimings {
  /** The `auth` frame must arrive within this (4408). */
  authTimeoutMs: number;
  /** The core sends `{op: "ping"}` this often. */
  pingIntervalMs: number;
  /** No client frame for this long closes with 4408. */
  silenceTimeoutMs: number;
  /** More than this buffered after a send closes with 4429. */
  maxBufferedBytes: number;
}

export const DEFAULT_WS_TIMINGS: WsTimings = {
  authTimeoutMs: 5_000,
  pingIntervalMs: 25_000,
  silenceTimeoutMs: 60_000,
  maxBufferedBytes: 1024 * 1024,
};

/** Incoming frames above this are refused by the WebSocket server itself. */
export const WS_MAX_PAYLOAD_BYTES = 64 * 1024;

const OPEN = 1;

/** The part of a `ws` socket the event stream uses (also what tests fake). */
export interface WsLike {
  readonly readyState: number;
  readonly bufferedAmount: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(event: "message", listener: (data: unknown, isBinary: boolean) => void): unknown;
  on(event: "close", listener: () => void): unknown;
}

/** Everything the core sends on the event socket. */
export type OutgoingFrame = ControlFrame | EventEnvelope | ConversationFrame | SubscriptionFrame;

/**
 * Sends one frame, then closes with 4429 when the client has fallen more than
 * `maxBufferedBytes` behind. Returns false when the socket is not (or no longer) usable.
 */
export function sendFrame(socket: WsLike, frame: OutgoingFrame, maxBufferedBytes: number): boolean {
  if (socket.readyState !== OPEN) return false;
  socket.send(JSON.stringify(frame));
  if (socket.bufferedAmount > maxBufferedBytes) {
    socket.close(CloseCodes.slowConsumer, "slow consumer");
    return false;
  }
  return true;
}

function parseFrame(data: unknown, isBinary: boolean): ClientFrame | null {
  if (isBinary) return null;
  let json: unknown;
  try {
    json = JSON.parse(Buffer.isBuffer(data) ? data.toString("utf8") : String(data));
  } catch {
    return null;
  }
  const result = ClientFrame.safeParse(json);
  return result.success ? result.data : null;
}

/**
 * One connection's life: auth frame, ready/resync, events, heartbeat, closes; after auth also
 * conversation subscriptions (at most 4), whose frames go straight to this socket and never
 * through the bus. Closing the socket ends them.
 */
function serveSocket(socket: WsLike, ctx: ApiContext, timings: WsTimings, host: string): void {
  const { auth, bus, log, conversationHub } = ctx;
  const foreign = ctx.foreign ?? NOTHING_FOREIGN;
  const timers: NodeJS.Timeout[] = [];
  let registered: RegisteredSocket | null = null;
  let unsubscribe: (() => void) | null = null;
  let unsubscribeControl: (() => void) | null = null;
  let silenceTimer: NodeJS.Timeout | null = null;
  let closed = false;

  const close = (code: number, reason: string) => {
    if (closed) return;
    closed = true;
    socket.close(code, reason);
  };
  const send = (frame: OutgoingFrame) => {
    if (!closed && !sendFrame(socket, frame, timings.maxBufferedBytes)) closed = true;
  };
  /** Session ids this socket subscribed to (refused ones are removed again). */
  const subscribed = new Set<string>();
  const subscriber: ConversationSubscriber = {
    send(frame) {
      send(frame);
      return !closed;
    },
  };
  const armSilence = () => {
    if (silenceTimer) clearTimeout(silenceTimer);
    silenceTimer = setTimeout(
      () => close(CloseCodes.timeout, "no client frame"),
      timings.silenceTimeoutMs,
    );
  };

  timers.push(setTimeout(() => close(CloseCodes.timeout, "no auth frame"), timings.authTimeoutMs));

  socket.on("message", (data, isBinary) => {
    if (closed) return;
    const frame = parseFrame(data, isBinary);

    if (registered === null) {
      for (const timer of timers.splice(0)) clearTimeout(timer);
      if (frame?.op !== "auth") {
        close(CloseCodes.unauthenticated, "auth frame expected");
        return;
      }
      const check = auth.tokens.check(frame.token);
      if (!check.ok) {
        close(CloseCodes.unauthenticated, check.error);
        return;
      }
      const deviceId = check.deviceId;
      if (auth.roleOf(deviceId) === null) {
        close(CloseCodes.revoked, "device revoked");
        return;
      }
      /** FB-83: the role is read for every event, so a change applies to this socket too. */
      const carried = (event: EventEnvelope): EventEnvelope | null => {
        const role = auth.roleOf(deviceId);
        if (role === "person") return event;
        return role === "core" && eventForCore(foreign, event) ? eventAsCore(event) : null;
      };
      registered = { deviceId, host, close };
      auth.sockets.add(registered);
      log.info("socket_ready", { deviceId });

      // Ready, the replayed events, then the live subscription, in one synchronous block, so
      // no event is missed or sent twice (AD-31).
      const resumed = frame.resume
        ? bus.resume(frame.resume.epoch, frame.resume.seq)
        : { events: [] };
      if ("events" in resumed) {
        const replay = resumed.events.map(carried).filter((event) => event !== null);
        send({ op: "ready", epoch: bus.epoch, seq: bus.seq, replayed: replay.length });
        for (const event of replay) send(event);
      } else {
        send({ op: "ready", epoch: bus.epoch, seq: bus.seq, replayed: 0 });
        send({ op: "resync", epoch: bus.epoch, seq: bus.seq, reason: resumed.resync });
      }
      unsubscribe = bus.subscribe((event) => {
        const shown = carried(event);
        if (shown !== null) send(shown);
      });
      // A reconcile ended (frames were held meanwhile): the client reloads the snapshot.
      unsubscribeControl = bus.onControl((reason) =>
        send({ op: "resync", epoch: bus.epoch, seq: bus.seq, reason }),
      );
      timers.push(setInterval(() => send({ op: "ping" }), timings.pingIntervalMs));
      timers.push(
        setTimeout(
          () => close(CloseCodes.unauthenticated, ErrorCodes.tokenExpired),
          Math.max(0, check.expiresAt - auth.now()),
        ),
      );
      armSilence();
      return;
    }

    armSilence();
    if (frame?.op === "ping") send({ op: "pong" });
    if (frame?.op === "subscribe") {
      const { sessionId } = frame;
      // FB-83 (AD-125): another machine's conversation is unknown to a `core` device.
      if (auth.roleOf(registered.deviceId) !== "person" && foreign.session(sessionId)) {
        send({ op: "subscription", sessionId, status: "refused", reason: "session_not_found" });
        return;
      }
      if (!subscribed.has(sessionId) && subscribed.size >= MAX_SUBSCRIPTIONS_PER_SOCKET) {
        send({
          op: "subscription",
          sessionId,
          status: "refused",
          reason: "too_many_subscriptions",
        });
        return;
      }
      subscribed.add(sessionId);
      void conversationHub.subscribe(sessionId, subscriber, frame.after ?? null).then(
        (outcome) => {
          // A superseded subscribe leaves the later one's entry in place.
          if (outcome === "refused") subscribed.delete(sessionId);
        },
        (error: unknown) => {
          subscribed.delete(sessionId);
          log.error("subscribe_failed", {
            sessionId,
            name: error instanceof Error ? error.name : "unknown",
          });
        },
      );
    }
    if (frame?.op === "unsubscribe") {
      subscribed.delete(frame.sessionId);
      conversationHub.unsubscribe(frame.sessionId, subscriber);
    }
  });

  socket.on("close", () => {
    closed = true;
    for (const timer of timers.splice(0)) clearTimeout(timer);
    if (silenceTimer) clearTimeout(silenceTimer);
    unsubscribe?.();
    unsubscribeControl?.();
    subscribed.clear();
    conversationHub.release(subscriber);
    if (registered) auth.sockets.remove(registered);
  });
}

/**
 * `GET /api/v1/events` (WebSocket, AD-31). The Origin check runs in `preValidation`, so a
 * refused upgrade gets an HTTP 421 and never a socket. A plain GET is 400 `bad_request`.
 */
export function registerEventsSocket(app: FastifyInstance, ctx: ApiContext): void {
  const timings = { ...DEFAULT_WS_TIMINGS, ...ctx.wsTimings };
  app.route({
    method: "GET",
    url: "/api/v1/events",
    preValidation: requireAllowedOrigin(),
    handler: async () => {
      throw new ApiError(400, ErrorCodes.badRequest, "WebSocket upgrade required.");
    },
    wsHandler: (socket, request) =>
      serveSocket(socket as WsLike, ctx, timings, request.effectiveHost),
  });
}
