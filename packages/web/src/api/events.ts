import {
  CloseCodes,
  ControlFrame,
  EventEnvelope,
  type EventEnvelope as EventEnvelopeType,
} from "@agent-hub/contract";

export type SocketStatus = "idle" | "connecting" | "live" | "reconnecting";

/** What the socket needs from the session. */
export interface SocketSession {
  getToken(): Promise<string>;
  invalidateToken(): void;
  forget(): Promise<void>;
}

export interface EventSocketOptions {
  session: SocketSession;
  url?: () => string;
  WebSocketImpl?: typeof WebSocket;
  /** Delay before reconnect attempt `n` (1-based). */
  backoffMs?: (attempt: number) => number;
}

function defaultUrl(): string {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.host}/api/v1/events`;
}

function defaultBackoff(attempt: number): number {
  return Math.min(30_000, 500 * 2 ** (attempt - 1));
}

/**
 * The event stream client (AD-31): sends the `auth` frame, answers `ping` with `pong`, hands
 * event envelopes to listeners. 4401 → sign in again and reconnect; 4403 → the device was
 * revoked: forget it; anything else → reconnect with backoff. Snapshot and resume come with
 * story 3.
 */
export class EventSocket {
  private ws: WebSocket | null = null;
  private status: SocketStatus = "idle";
  private attempt = 0;
  private stopped = true;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly eventListeners = new Set<(event: EventEnvelopeType) => void>();
  private readonly statusListeners = new Set<() => void>();
  private readonly options: Required<EventSocketOptions>;

  constructor(options: EventSocketOptions) {
    this.options = {
      url: defaultUrl,
      WebSocketImpl: globalThis.WebSocket,
      backoffMs: defaultBackoff,
      ...options,
    };
  }

  getStatus = (): SocketStatus => this.status;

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

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.attempt = 0;
    void this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const ws = this.ws;
    this.ws = null;
    ws?.close(1000, "client stop");
    this.setStatus("idle");
  }

  private setStatus(status: SocketStatus): void {
    if (this.status === status) return;
    this.status = status;
    for (const listener of this.statusListeners) listener();
  }

  private scheduleReconnect(): void {
    if (this.stopped) return;
    this.attempt += 1;
    this.setStatus("reconnecting");
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.connect();
    }, this.options.backoffMs(this.attempt));
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    if (this.status !== "reconnecting") this.setStatus("connecting");
    let token: string;
    try {
      token = await this.options.session.getToken();
    } catch {
      // Offline or unpaired: the session state says which; retry while not stopped.
      this.scheduleReconnect();
      return;
    }
    if (this.stopped) return;
    const ws = new this.options.WebSocketImpl(this.options.url());
    this.ws = ws;
    ws.addEventListener("open", () => {
      ws.send(JSON.stringify({ op: "auth", token }));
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
    const control = ControlFrame.safeParse(json);
    if (control.success) {
      const frame = control.data;
      if (frame.op === "ready") {
        this.attempt = 0;
        this.setStatus("live");
      } else if (frame.op === "ping") {
        ws.send(JSON.stringify({ op: "pong" }));
      }
      return;
    }
    const event = EventEnvelope.safeParse(json);
    if (event.success) {
      for (const listener of this.eventListeners) listener(event.data);
    }
  }

  private onClose(ws: WebSocket, code: number): void {
    if (ws !== this.ws) return;
    this.ws = null;
    if (this.stopped) return;
    if (code === CloseCodes.revoked) {
      this.stop();
      void this.options.session.forget();
      return;
    }
    if (code === CloseCodes.unauthenticated) this.options.session.invalidateToken();
    this.scheduleReconnect();
  }
}
