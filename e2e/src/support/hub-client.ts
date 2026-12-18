/**
 * A lean hub client for the e2e workspace: pairing code over the admin socket, WebCrypto
 * pairing and challenge/token, snapshot, commands and the event WebSocket. It deliberately
 * does not import `packages/core/test/support` (story 1.11 extends it).
 */

import { randomBytes, webcrypto } from "node:crypto";
import { request as httpRequest } from "node:http";
import {
  AdminPairingCode,
  AuthChallengeResponse,
  AuthTokenResponse,
  authChallengeMessage,
  EventEnvelope,
  PairResponse,
  Snapshot,
} from "@agent-hub/contract";
import { ipc } from "@agent-hub/platform/ipc";

const { subtle } = webcrypto;
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** `cmd_` + a ULID (48-bit time, 80 random bits, Crockford base32). */
export function newCommandId(): string {
  let time = Date.now();
  let head = "";
  for (let i = 0; i < 10; i += 1) {
    head = CROCKFORD[time % 32] + head;
    time = Math.floor(time / 32);
  }
  const tail = [...randomBytes(16)].map((byte) => CROCKFORD[byte % 32]).join("");
  return `cmd_${head}${tail}`;
}

/** One HTTP request over a Unix socket (the admin socket). */
function socketRequest(socketPath: string, method: string, path: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ ...ipc.httpOptions(socketPath), method, path }, (response) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => {
        text += chunk;
      });
      response.on("end", () => {
        if ((response.statusCode ?? 0) >= 300) {
          reject(new Error(`admin ${path} answered ${response.statusCode}`));
          return;
        }
        resolve(JSON.parse(text));
      });
    });
    req.on("error", reject);
    req.end();
  });
}

export interface HttpAnswer {
  status: number;
  body: unknown;
}

/**
 * One request over the admin socket with an optional JSON body; any status resolves (e.g.
 * `POST /admin/v1/debug/clock-jump {ms}` → 202 in dev, 404 otherwise).
 */
export function adminRequest(
  socketPath: string,
  method: "GET" | "POST",
  path: string,
  body?: unknown,
): Promise<HttpAnswer> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> =
      body === undefined ? {} : { "content-type": "application/json" };
    const req = httpRequest(
      { ...ipc.httpOptions(socketPath), method, path, headers },
      (response) => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          text += chunk;
        });
        response.on("end", () => {
          let parsed: unknown = text;
          try {
            parsed = JSON.parse(text);
          } catch {
            // not JSON
          }
          resolve({ status: response.statusCode ?? 0, body: parsed });
        });
      },
    );
    req.on("error", reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

/** A control frame from the core (`ready`, `resync`; heartbeats are not kept). */
export interface ControlFrameSeen {
  op: string;
  epoch?: string;
  seq?: number;
  reason?: string;
  replayed?: number;
  /** `Date.now()` when it arrived. */
  at: number;
}

export interface EventStream {
  /** Every event envelope received, in order. */
  events: EventEnvelope[];
  /** `Date.now()` when each of `events` arrived (same index). */
  receivedAt: number[];
  /** Every `ready` and `resync` control frame received, in order. */
  controls: ControlFrameSeen[];
  /** Resolves with the first control frame (already received or later) matching `predicate`. */
  waitForControl(
    predicate: (frame: ControlFrameSeen) => boolean,
    ms: number,
  ): Promise<ControlFrameSeen>;
  /** Resolves with the first event (already received or later) matching `predicate`. */
  waitFor(predicate: (event: EventEnvelope) => boolean, ms: number): Promise<EventEnvelope>;
  /** Resolves when the socket closes, with the close code and reason (e.g. 4403 revoked). */
  closed: Promise<{ code: number; reason: string }>;
  close(): void;
}

export class HubClient {
  readonly baseUrl: string;
  private readonly keyPair: webcrypto.CryptoKeyPair;
  deviceId = "";
  token = "";

  private constructor(baseUrl: string, keyPair: webcrypto.CryptoKeyPair) {
    this.baseUrl = baseUrl;
    this.keyPair = keyPair;
  }

  /** Pairs a new device with a code from the admin socket and signs it in. */
  static async pair(baseUrl: string, adminSock: string, name = "e2e"): Promise<HubClient> {
    const { code } = AdminPairingCode.parse(
      await socketRequest(adminSock, "POST", "/admin/v1/pairing-codes"),
    );
    return HubClient.pairWithCode(baseUrl, code, { name });
  }

  /**
   * Pairs a new device with `code` at `baseUrl` (a TLS proxy URL works once its certificate is
   * trusted) and signs it in; `formFactor: "phone"` is what the phone entry sends.
   */
  static async pairWithCode(
    baseUrl: string,
    code: string,
    options: { name?: string; formFactor?: "desktop" | "phone" } = {},
  ): Promise<HubClient> {
    const { client, answer } = await HubClient.tryPair(baseUrl, code, options);
    if (answer.status !== 200) throw new Error(`pair answered ${answer.status}`);
    client.deviceId = PairResponse.parse(answer.body).device.deviceId;
    await client.signIn();
    return client;
  }

  /** One pairing attempt with a fresh key; any answer resolves (for refusal checks). */
  static async tryPair(
    baseUrl: string,
    code: string,
    options: { name?: string; formFactor?: "desktop" | "phone" } = {},
  ): Promise<{ client: HubClient; answer: HttpAnswer }> {
    const keyPair = (await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
      "sign",
      "verify",
    ])) as webcrypto.CryptoKeyPair;
    const client = new HubClient(baseUrl, keyPair);
    const publicKey = await subtle.exportKey("jwk", keyPair.publicKey);
    const answer = await client.http("POST", "/api/v1/pair", {
      code,
      name: options.name ?? "e2e",
      publicKey,
      ...(options.formFactor === undefined ? {} : { formFactor: options.formFactor }),
    });
    return { client, answer };
  }

  async signIn(): Promise<void> {
    const challenge = await this.http("POST", "/api/v1/auth/challenge", {
      deviceId: this.deviceId,
    });
    const { nonce } = AuthChallengeResponse.parse(challenge.body);
    const signature = await subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      this.keyPair.privateKey,
      new TextEncoder().encode(authChallengeMessage(this.deviceId, nonce)),
    );
    const answer = await this.http("POST", "/api/v1/auth/token", {
      deviceId: this.deviceId,
      nonce,
      signature: Buffer.from(signature).toString("base64url"),
    });
    this.token = AuthTokenResponse.parse(answer.body).token;
  }

  async http(method: "GET" | "POST", path: string, body?: unknown): Promise<HttpAnswer> {
    const headers: Record<string, string> = {};
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // not JSON
    }
    return { status: response.status, body: parsed };
  }

  async snapshot(): Promise<Snapshot> {
    const answer = await this.http("GET", "/api/v1/snapshot");
    if (answer.status !== 200) throw new Error(`snapshot answered ${answer.status}`);
    return Snapshot.parse(answer.body);
  }

  command(name: string, body: Record<string, unknown>): Promise<HttpAnswer> {
    return this.http("POST", `/api/v1/commands/${name}`, { commandId: newCommandId(), ...body });
  }

  /** Opens the event socket and authenticates; resolves after `ready`. */
  async events(resume?: { epoch: string; seq: number }): Promise<EventStream> {
    const url = `${this.baseUrl.replace(/^http/, "ws")}/api/v1/events`;
    const ws = new WebSocket(url);
    const events: EventEnvelope[] = [];
    const receivedAt: number[] = [];
    const controls: ControlFrameSeen[] = [];
    const controlWaiters = new Set<() => void>();
    const waiters = new Set<{
      predicate: (e: EventEnvelope) => boolean;
      done: (e: EventEnvelope) => void;
    }>();
    let resolveReady: () => void = () => {};
    const ready = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });
    const closed = new Promise<{ code: number; reason: string }>((resolve) =>
      ws.addEventListener("close", (event) => resolve({ code: event.code, reason: event.reason })),
    );
    ws.addEventListener("message", (message) => {
      const frame = JSON.parse(String(message.data)) as { op?: string };
      if (frame.op === "ping") ws.send(JSON.stringify({ op: "pong" }));
      if (frame.op === "ready" || frame.op === "resync") {
        controls.push({ ...(frame as Omit<ControlFrameSeen, "at">), at: Date.now() });
        for (const waiter of [...controlWaiters]) waiter();
      }
      if (frame.op === "ready") resolveReady();
      if (frame.op !== undefined) return;
      const event = EventEnvelope.parse(frame);
      events.push(event);
      receivedAt.push(Date.now());
      for (const waiter of [...waiters]) if (waiter.predicate(event)) waiter.done(event);
    });
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve());
      ws.addEventListener("error", () => reject(new Error("event socket error")));
    });
    ws.send(JSON.stringify({ op: "auth", token: this.token, ...(resume ? { resume } : {}) }));
    await ready;
    return {
      events,
      receivedAt,
      controls,
      waitForControl(predicate, ms) {
        return new Promise((resolve, reject) => {
          const check = () => {
            const hit = controls.find(predicate);
            if (!hit) return;
            clearTimeout(timer);
            controlWaiters.delete(check);
            resolve(hit);
          };
          const timer = setTimeout(() => {
            controlWaiters.delete(check);
            reject(new Error(`no matching control frame within ${ms} ms`));
          }, ms);
          controlWaiters.add(check);
          check();
        });
      },
      waitFor(predicate, ms) {
        const found = events.find(predicate);
        if (found) return Promise.resolve(found);
        return new Promise((resolve, reject) => {
          const waiter = {
            predicate,
            done: (event: EventEnvelope) => {
              clearTimeout(timer);
              waiters.delete(waiter);
              resolve(event);
            },
          };
          const timer = setTimeout(() => {
            waiters.delete(waiter);
            reject(new Error(`no matching event within ${ms} ms`));
          }, ms);
          waiters.add(waiter);
        });
      },
      closed,
      close() {
        ws.close();
      },
    };
  }

  /**
   * Opens the event socket for conversation frames (E02): every parsed frame with its
   * arrival time, `send` for client frames (`subscribe`/`unsubscribe`), resolves after `ready`.
   */
  async frames(resume?: { epoch: string; seq: number }): Promise<FrameStream> {
    const url = `${this.baseUrl.replace(/^http/, "ws")}/api/v1/events`;
    const ws = new WebSocket(url);
    const frames: Array<Record<string, unknown>> = [];
    const receivedAt: number[] = [];
    const waiters = new Set<() => void>();
    let resolveReady: () => void = () => {};
    const ready = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });
    const closed = new Promise<void>((resolve) => ws.addEventListener("close", () => resolve()));
    ws.addEventListener("message", (message) => {
      const frame = JSON.parse(String(message.data)) as Record<string, unknown>;
      if (frame.op === "ready") resolveReady();
      if (frame.op === "ping") ws.send(JSON.stringify({ op: "pong" }));
      frames.push(frame);
      receivedAt.push(Date.now());
      for (const waiter of [...waiters]) waiter();
    });
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve());
      ws.addEventListener("error", () => reject(new Error("event socket error")));
    });
    ws.send(JSON.stringify({ op: "auth", token: this.token, ...(resume ? { resume } : {}) }));
    await ready;
    return {
      frames,
      receivedAt,
      send(frame) {
        ws.send(JSON.stringify(frame));
      },
      waitFor(predicate, ms, from = 0) {
        const find = () => frames.slice(from).find(predicate);
        const found = find();
        if (found) return Promise.resolve(found);
        return new Promise((resolve, reject) => {
          const check = () => {
            const hit = find();
            if (!hit) return;
            clearTimeout(timer);
            waiters.delete(check);
            resolve(hit);
          };
          const timer = setTimeout(() => {
            waiters.delete(check);
            reject(new Error(`no matching frame within ${ms} ms`));
          }, ms);
          waiters.add(check);
        });
      },
      async close() {
        ws.close();
        await closed;
      },
    };
  }
}

export interface FrameStream {
  /** Every frame received (control, event and conversation frames), in order. */
  frames: Array<Record<string, unknown>>;
  /** `Date.now()` when each of `frames` arrived (same index). */
  receivedAt: number[];
  send(frame: Record<string, unknown>): void;
  /** The first frame from index `from` on (already received or later) matching `predicate`. */
  waitFor(
    predicate: (frame: Record<string, unknown>) => boolean,
    ms: number,
    from?: number,
  ): Promise<Record<string, unknown>>;
  close(): Promise<void>;
}
