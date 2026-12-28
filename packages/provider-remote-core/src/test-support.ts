/**
 * A fake hub for the link's tests: an injected `fetch` and `WebSocket` over one in-memory state,
 * written from the contract. No network.
 */
import { CORE_LINK_FEATURE, type Session, type Snapshot } from "@agent-hub/contract";
import type { LinkRecord, SocketLike } from "./link.ts";

export const ORIGIN = "https://pc.example.ts.net:47843";
export const CORE_ID = "core_01ARZ3NDEKTSV4RRFFQ69G5FAV";
export const EPOCH = "ep_01ARZ3NDEKTSV4RRFFQ69G5FAV";
export const EPOCH_2 = "ep_01BX5ZZKBKACTAV9WEVGEMMVRZ";

export function session(sessionId: string, extra: Partial<Session> = {}): Session {
  const at = new Date(Date.now()).toISOString();
  return {
    sessionId,
    provider: "claude",
    projectId: "prj_01ARZ3NDEKTSV4RRFFQ69G5FAV",
    title: null,
    cwd: "C:\\work\\shop",
    relativeCwd: "",
    origin: "cli",
    holder: "none",
    state: "idle",
    stateSince: at,
    waitingFor: null,
    activity: { kind: "idle", since: at, tool: null },
    live: true,
    pid: 1,
    backgroundId: null,
    backgroundState: null,
    startedAt: at,
    lastActivityAt: at,
    endReason: null,
    steer: { message: false, interrupt: false, continue: false, stop: false, reason: null },
    warning: null,
    attentionCount: 0,
    artifactCount: 0,
    subagentCounts: { running: 0, silent: 0, flagged: 0 },
    alert: null,
    alertAt: null,
    ...extra,
  };
}

export async function testRecord(): Promise<LinkRecord> {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  return {
    origin: ORIGIN,
    deviceId: "dev_01ARZ3NDEKTSV4RRFFQ69G5FAV",
    privateKeyJwk: await crypto.subtle.exportKey("jwk", pair.privateKey),
    coreId: CORE_ID,
  };
}

export class FakeSocket implements SocketLike {
  readonly sent: Array<Record<string, unknown>> = [];
  closed = false;
  private readonly listeners = new Map<string, Array<(event: never) => void>>();
  private readonly hub: FakeHub;

  constructor(hub: FakeHub, url: string) {
    this.hub = hub;
    hub.sockets.push(this);
    hub.socketUrls.push(url);
    queueMicrotask(() => this.fire("open", {}));
  }

  addEventListener(type: string, listener: (event: never) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  private fire(type: string, event: unknown): void {
    if (this.closed && type !== "close") return;
    for (const listener of this.listeners.get(type) ?? []) listener(event as never);
  }

  send(data: string): void {
    const frame = JSON.parse(data) as Record<string, unknown>;
    this.sent.push(frame);
    if (this.hub.mode === "freeze") return;
    queueMicrotask(() => {
      if (frame.op === "ping") this.push({ op: "pong" });
      if (frame.op === "auth") this.hub.authenticate(this, frame);
    });
  }

  push(frame: unknown): void {
    this.fire("message", { data: JSON.stringify(frame) });
  }

  close(): void {
    this.closed = true;
  }

  /** The other side closes. */
  drop(code: number, reason = ""): void {
    this.closed = true;
    this.fire("close", { code, reason });
  }
}

export class FakeHub {
  /** `up`; `refused` (nothing listens); `502` (a dead core behind a tunnel); `freeze`. */
  mode: "up" | "refused" | "502" | "freeze" | "redirect" = "up";
  meta: Record<string, unknown> = {
    apiVersion: 1,
    minClientVersion: "0.1.0",
    coreVersion: "0.3.0",
    epoch: EPOCH,
    features: [CORE_LINK_FEATURE],
    os: "windows",
  };
  seq = 10;
  coreId = CORE_ID;
  sessions: unknown[] = [];
  extra: Partial<Snapshot> | Record<string, unknown> = {};
  /** How far this hub's clock runs ahead. */
  skewMs = 0;
  revoked = false;
  readonly tokens = new Set<string>();
  readonly calls: string[] = [];
  readonly sockets: FakeSocket[] = [];
  readonly socketUrls: string[] = [];
  /** What each socket was opened with besides its address. */
  readonly socketOptions: unknown[] = [];
  /** Sent right after `ready`. */
  onReady: (socket: FakeSocket) => void = () => {};
  /** Held answers of other routes, for the request limit. */
  readonly held: Array<() => void> = [];
  /** The routes whose answers are held. */
  slow = (path: string): boolean => path.startsWith("/api/v1/slow/");
  private issued = 0;
  /**
   * Answers the other routes: a status and a body, `"lost"` (the connection breaks after the
   * request was taken) or undefined (the default answer).
   */
  answer: (url: URL, body: unknown) => { status: number; body?: unknown } | "lost" | undefined =
    () => undefined;
  /** Every request past sign-in with its query and body. */
  readonly requests: Array<{ path: string; search: string; body: unknown }> = [];

  get socket(): FakeSocket {
    const socket = this.sockets.at(-1);
    if (!socket) throw new Error("no socket");
    return socket;
  }

  count(path: string): number {
    return this.calls.filter((call) => call === path).length;
  }

  event(type: string, data: unknown, seq = this.seq + 1): void {
    this.seq = seq;
    this.socket.push({ epoch: this.meta.epoch, seq, type, at: new Date().toISOString(), data });
  }

  authenticate(socket: FakeSocket, frame: Record<string, unknown>): void {
    if (!this.tokens.has(String(frame.token))) {
      socket.drop(4401);
      return;
    }
    const resume = frame.resume as { epoch: string } | undefined;
    socket.push({ op: "ready", epoch: this.meta.epoch, seq: this.seq, replayed: 0 });
    if (resume && resume.epoch !== this.meta.epoch) {
      socket.push({ op: "resync", epoch: this.meta.epoch, seq: this.seq, reason: "epoch_changed" });
    }
    this.onReady(socket);
  }

  snapshot(): Record<string, unknown> {
    const at = new Date(Date.now() + this.skewMs).toISOString();
    return {
      epoch: this.meta.epoch,
      seq: this.seq,
      generatedAt: at,
      core: {
        version: "0.3.0",
        startedAt: at,
        reconciledAt: at,
        os: "windows",
        coreId: this.coreId,
      },
      health: {
        agentsPoll: "ok",
        swttch: "absent",
        history: "ok",
        lastPollAt: null,
        lastHookAt: null,
      },
      projects: [],
      sessions: this.sessions,
      attention: [],
      subagents: [],
      ...this.extra,
    };
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    this.calls.push(path);
    if (this.mode === "refused") throw new TypeError("fetch failed");
    if (this.mode === "freeze") {
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
    }
    if (this.mode === "502") return new Response("bad gateway", { status: 502 });
    if (this.mode === "redirect") {
      return new Response(null, { status: 302, headers: { location: "https://evil.example/" } });
    }
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    const unknown = () => json({ error: { code: "device_unknown", message: "" } }, 401);
    if (path === "/api/meta") return json(this.meta);
    if (path === "/api/v1/auth/challenge") {
      return this.revoked ? unknown() : json({ nonce: "n".repeat(43) });
    }
    if (path === "/api/v1/auth/token") {
      if (this.revoked) return unknown();
      this.issued += 1;
      const token = `token-${this.issued}`;
      this.tokens.add(token);
      return json({ token });
    }
    const bearer = new Headers(init?.headers).get("authorization")?.slice("Bearer ".length);
    if (!bearer || !this.tokens.has(bearer)) {
      return json({ error: { code: "unauthenticated", message: "" } }, 401);
    }
    if (path === "/api/v1/snapshot") return json(this.snapshot());
    if (path === "/api/v1/huge") return new Response("x".repeat(9 * 1024 * 1024));
    if (this.slow(path)) {
      await new Promise<void>((resolve) => this.held.push(resolve));
    }
    const url = new URL(String(input));
    const sent = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : null;
    this.requests.push({ path, search: url.search, body: sent });
    const answer = this.answer(url, sent);
    if (answer === "lost") throw new TypeError("fetch failed");
    if (answer) return json(answer.body ?? null, answer.status);
    return json({ path });
  };

  WebSocket(): new (url: string, options?: unknown) => FakeSocket {
    const hub = this;
    return class extends FakeSocket {
      constructor(url: string, options?: unknown) {
        hub.socketOptions.push(options);
        super(hub, url);
      }
    };
  }
}

/** Signing runs on a thread of its own: how many operations have not come back yet. */
let signing = 0;
for (const name of ["importKey", "sign"] as const) {
  const real = crypto.subtle[name].bind(crypto.subtle) as (...args: unknown[]) => Promise<unknown>;
  Object.defineProperty(crypto.subtle, name, {
    configurable: true,
    value: async (...args: unknown[]) => {
      signing += 1;
      try {
        return await real(...args);
      } finally {
        signing -= 1;
      }
    },
  });
}

/**
 * Lets real promises (key signing, response bodies) run without moving the clock: until `done`, or
 * without it until 30 turns passed with no signing under way. The limit is real time
 * (`performance` is not faked): a number of turns passes in a few milliseconds, before a signature
 * on a slower machine.
 */
export async function settle(done?: () => boolean): Promise<void> {
  const until = performance.now() + 4000;
  let quiet = 0;
  while (performance.now() < until) {
    await new Promise((resolve) => setImmediate(resolve));
    quiet = signing === 0 ? quiet + 1 : 0;
    if (done ? done() : quiet > 30) return;
  }
  throw new Error("timed out");
}
