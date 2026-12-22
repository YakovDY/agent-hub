import {
  type ClientFrame,
  CloseCodes,
  ControlFrame,
  ConversationStreamFrame,
  type ConversationStreamFrame as ConversationStreamFrameType,
  EventEnvelope,
  type EventEnvelope as EventEnvelopeType,
  type ReadyFrame,
  type ResyncFrame,
} from "@agent-hub/contract";
import { callAll } from "./listeners.ts";
import { type OnUnknown, readEventData } from "./tolerant.ts";
import { tolerantItems } from "./tolerant-items.ts";

/**
 * `connecting` until the first `ready`; `reconnecting` from a drop until the next `ready`;
 * `stale` while open but silent for `staleMs` (the core pings every 25 s).
 */
export type SocketStatus = "idle" | "connecting" | "live" | "reconnecting" | "stale";

/** Where the client's state stands, sent as `resume` in the `auth` frame. */
export interface ResumePosition {
  epoch: string;
  seq: number;
}

/** No frame for this long while open shows `stale` (arch-epic Web client banner). */
export const STALE_AFTER_MS = 60_000;
/** A stale socket that stays silent this much longer after our ping is dropped and redialled. */
export const STALE_GRACE_MS = 10_000;

/** What the socket needs from the session. */
export interface SocketSession {
  getToken(): Promise<string>;
  invalidateToken(): void;
  /** The core revoked this device. `true`: another window paired again; go on as that device. */
  forget(): Promise<unknown>;
}

export interface EventSocketOptions {
  session: SocketSession;
  url?: () => string;
  WebSocketImpl?: typeof WebSocket;
  /** Delay before reconnect attempt `n` (1-based). */
  backoffMs?: (attempt: number) => number;
  /** The position to resume from, read on every connect (null: no state yet). */
  resume?: () => ResumePosition | null;
  staleMs?: number;
  staleGraceMs?: number;
  /** Clock for `getLastFrameAt` (epoch ms). */
  now?: () => number;
  /** Told when a frame holds a value this library does not know. */
  onUnknown?: OnUnknown;
}

/** Frames a newer core may extend inside; a frame with another `op` is left alone. */
const CONTROL_OPS: ReadonlySet<unknown> = new Set(["ready", "resync", "ping", "pong"]);
const CONVERSATION_OPS: ReadonlySet<unknown> = new Set(["conversation", "subscription"]);

/** The socket of the page's own address. Outside a browser pass `url`. */
function defaultUrl(): string {
  const protocol = globalThis.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${globalThis.location.host}/api/v1/events`;
}

function defaultBackoff(attempt: number): number {
  return Math.min(30_000, 500 * 2 ** (attempt - 1));
}

/**
 * The event stream client (AD-31): sends the `auth` frame (with `resume` from the store),
 * answers `ping` with `pong`, hands event envelopes and `ready`/`resync` to listeners, and
 * (E02) sends `subscribe`/`unsubscribe` and hands `conversation`/`subscription` frames to their
 * listeners. Subscriptions do not survive a reconnect: their owners resubscribe on `ready`.
 * 4401 → sign in again and reconnect; 4403 → the device was revoked: forget it; anything
 * else → reconnect with backoff.
 */
export class EventSocket {
  private ws: WebSocket | null = null;
  private status: SocketStatus = "idle";
  private attempt = 0;
  private stopped = true;
  /** Raised by `start` and `stop`: a connect that waited for its token over one of them ends. */
  private run = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private staleTimer: ReturnType<typeof setTimeout> | null = null;
  private deadTimer: ReturnType<typeof setTimeout> | null = null;
  private lastFrameAt: number | null = null;
  private readonly eventListeners = new Set<(event: EventEnvelopeType) => void>();
  private readonly controlListeners = new Set<(frame: ReadyFrame | ResyncFrame) => void>();
  private readonly conversationListeners = new Set<(frame: ConversationStreamFrameType) => void>();
  private readonly statusListeners = new Set<() => void>();
  private readonly options: Required<EventSocketOptions>;

  constructor(options: EventSocketOptions) {
    this.options = {
      url: defaultUrl,
      WebSocketImpl: globalThis.WebSocket,
      backoffMs: defaultBackoff,
      resume: () => null,
      staleMs: STALE_AFTER_MS,
      staleGraceMs: STALE_GRACE_MS,
      now: Date.now,
      onUnknown: () => {},
      ...options,
    };
  }

  getStatus = (): SocketStatus => this.status;

  /** The current reconnect attempt (1-based while `reconnecting`, else 0). */
  getAttempt = (): number => this.attempt;

  /** When the last frame arrived (epoch ms); null before the first one. */
  getLastFrameAt = (): number | null => this.lastFrameAt;

  /**
   * The phone returned to the foreground or the network came back (AD-77): on a live or stale
   * socket ping now and redial if no frame answers within the grace; on a socket waiting for its
   * backoff redial now; otherwise nothing.
   */
  checkNow(): void {
    if (this.stopped) return;
    const ws = this.ws;
    if ((this.status === "live" || this.status === "stale") && ws && ws.readyState === 1) {
      if (this.deadTimer) return;
      if (this.staleTimer) clearTimeout(this.staleTimer);
      this.staleTimer = null;
      ws.send(JSON.stringify({ op: "ping" }));
      this.armDeadTimer(ws);
      return;
    }
    if (this.status === "reconnecting" && this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
      void this.connect();
    }
  }

  private armDeadTimer(ws: WebSocket): void {
    this.deadTimer = setTimeout(() => {
      this.deadTimer = null;
      if (ws !== this.ws) return;
      this.ws = null;
      ws.close(1000, "stale");
      this.scheduleReconnect();
    }, this.options.staleGraceMs);
  }

  subscribeStatus = (listener: () => void): (() => void) => {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  };

  onEvent(listener: (event: EventEnvelopeType) => void): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  /** `ready` after every auth, `resync` when the client must reload the snapshot. */
  onControl(listener: (frame: ReadyFrame | ResyncFrame) => void): () => void {
    this.controlListeners.add(listener);
    return () => {
      this.controlListeners.delete(listener);
    };
  }

  /** `conversation` and `subscription` frames (unsequenced; never part of the event order). */
  onConversation(listener: (frame: ConversationStreamFrameType) => void): () => void {
    this.conversationListeners.add(listener);
    return () => {
      this.conversationListeners.delete(listener);
    };
  }

  /** Sends a client frame on the authenticated socket; false when it is not live now. */
  send(frame: ClientFrame): boolean {
    const ws = this.ws;
    if (!ws || (this.status !== "live" && this.status !== "stale")) return false;
    if (ws.readyState !== 1) return false;
    ws.send(JSON.stringify(frame));
    return true;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.run += 1;
    this.attempt = 0;
    void this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.run += 1;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.clearStaleTimers();
    this.attempt = 0;
    const ws = this.ws;
    this.ws = null;
    ws?.close(1000, "client stop");
    this.setStatus("idle");
  }

  private setStatus(status: SocketStatus, force = false): void {
    if (this.status === status && !force) return;
    this.status = status;
    callAll(this.statusListeners);
  }

  private clearStaleTimers(): void {
    if (this.staleTimer) clearTimeout(this.staleTimer);
    if (this.deadTimer) clearTimeout(this.deadTimer);
    this.staleTimer = null;
    this.deadTimer = null;
  }

  /** Any frame proves the link: re-arm the silence timers and leave `stale`. */
  private sawFrame(ws: WebSocket): void {
    this.lastFrameAt = this.options.now();
    this.clearStaleTimers();
    if (this.status === "stale") this.setStatus("live");
    if (this.status !== "live") return;
    this.staleTimer = setTimeout(() => {
      this.staleTimer = null;
      if (ws !== this.ws) return;
      this.setStatus("stale");
      // Ask for a frame; a link that stays silent is dropped and redialled.
      ws.send(JSON.stringify({ op: "ping" }));
      this.armDeadTimer(ws);
    }, this.options.staleMs);
  }

  private scheduleReconnect(): void {
    if (this.stopped) return;
    this.clearStaleTimers();
    this.attempt += 1;
    this.setStatus("reconnecting", true);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.connect();
    }, this.options.backoffMs(this.attempt));
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    if (this.status !== "reconnecting") this.setStatus("connecting");
    const { run } = this;
    let token: string;
    try {
      token = await this.options.session.getToken();
    } catch {
      // Offline or unpaired: the session state says which; retry while not stopped.
      if (run === this.run) this.scheduleReconnect();
      return;
    }
    if (run !== this.run) return;
    const ws = new this.options.WebSocketImpl(this.options.url());
    this.ws = ws;
    ws.addEventListener("open", () => {
      const resume = this.options.resume();
      ws.send(JSON.stringify({ op: "auth", token, ...(resume ? { resume } : {}) }));
    });
    ws.addEventListener("message", (message) => this.onMessage(ws, message.data));
    ws.addEventListener("close", (close) => this.onClose(ws, close.code));
  }

  private onMessage(ws: WebSocket, data: unknown): void {
    if (ws !== this.ws) return;
    let json: unknown;
    try {
      json = JSON.parse(String(data));
    } catch {
      return;
    }
    const op = (json as { op?: unknown } | null)?.op;
    const { onUnknown } = this.options;
    const frame = CONTROL_OPS.has(op) ? readEventData(ControlFrame, json, onUnknown) : null;
    if (frame) {
      if (frame.op === "ready") {
        this.attempt = 0;
        this.setStatus("live");
      }
      this.sawFrame(ws);
      if (frame.op === "ping") {
        ws.send(JSON.stringify({ op: "pong" }));
      } else if (frame.op === "ready" || frame.op === "resync") {
        callAll(this.controlListeners, frame);
      }
      return;
    }
    this.sawFrame(ws);
    if (CONVERSATION_OPS.has(op)) {
      const conversation = readEventData(ConversationStreamFrame, tolerantItems(json), onUnknown);
      if (!conversation) return;
      callAll(this.conversationListeners, conversation);
      return;
    }
    const event = EventEnvelope.safeParse(json);
    if (event.success) callAll(this.eventListeners, event.data);
  }

  private onClose(ws: WebSocket, code: number): void {
    if (ws !== this.ws) return;
    this.ws = null;
    this.clearStaleTimers();
    if (this.stopped) return;
    if (code === CloseCodes.revoked) {
      this.stop();
      const { run } = this;
      this.options.session.forget().then(
        (pairedAgain) => {
          if (pairedAgain === true && run === this.run) this.start();
        },
        () => {},
      );
      return;
    }
    if (code === CloseCodes.unauthenticated) this.options.session.invalidateToken();
    this.scheduleReconnect();
  }
}
