/**
 * The link to another hub (FB-83; AD-120, AD-123): it signs in as a paired device with the role
 * `core`, takes the snapshot, follows the event socket and keeps the mirror and the link's state.
 * Only this side dials. Everything it holds is in memory. No provider code here: the plugin turns
 * the mirror into provider facts.
 *
 * - The socket is pinged every 15 s and given up after 10 s without a frame: a sleeping computer
 *   closes nothing.
 * - A lost link is `connecting` for 30 s, then `offline`; it dials again after 1, 2, 5, 10 and
 *   then every 30 s, and at once on `wake()`.
 * - The waits start again from 1 s only after the link held for 30 s, so a hub that accepts and
 *   closes, or changes its epoch all the time, is asked less and less often.
 * - 4401 and 401 sign in again without showing a loss. 4403 and `device_unknown` mean
 *   `unpaired`: it then dials only on `wake()`.
 * - FB-116: each attempt tries the roads in turn, the computer's own address first. Only the
 *   computer's own refusal means `unpaired`; a gateway's is about the road. A change of road
 *   shows no loss and keeps the sessions; what is under way finishes on the old one.
 */
import {
  authChallengeMessage,
  type ClientFrame,
  CloseCodes,
  CORE_LINK_FEATURE,
  ControlFrame,
  CoreOs,
  EventEnvelope,
  EventTypes,
  hubPageOrigin,
  type MachineLink,
  type MachineLinkStatus,
  type Project,
  Session,
} from "@agent-hub/contract";
import type { ViaRoad } from "@agent-hub/contract/provider/v2";
import {
  errorCodeOf,
  type HttpRequest,
  type HttpResponse,
  httpRequest,
  LinkError,
  MAX_RESPONSE_BYTES,
  SYSTEM_TIMERS,
  type Timers,
} from "./http.ts";
import { Limiter } from "./limiter.ts";
import { Mirror, type MirrorChange, type RemoteState } from "./mirror.ts";
import { shiftTimes, tolerantParse } from "./parse.ts";
import {
  DIRECT_TIMEOUT_MS,
  GATEWAY_REASON,
  gateHeaders,
  PROBE_MS,
  RENEW_WAIT_MS,
  type Road,
  refusedByGateway,
  roadKey,
  roadsOf,
} from "./road.ts";

export const PING_MS = 15_000;
export const PONG_MS = 10_000;
export const GRACE_MS = 30_000;
export const REQUEST_TIMEOUT_MS = 10_000;
export const MAX_REQUESTS = 6;
export const BACKOFF_MS: readonly number[] = [1000, 2000, 5000, 10_000, 30_000];
/** A hub's tokens last 12 h; one this old is not trusted with a body that cannot be resent. */
const TOKEN_RENEW_MS = 11 * 60 * 60_000;
/** A clock that differs by less is left alone. */
const CLOCK_TOLERANCE_MS = 2000;
/** A second 4401 inside this time is a loss, not a new sign-in (no hot loop). */
const REAUTH_MS = 10_000;
/** A link that held this long starts its waits from the shortest again. */
const STABLE_MS = 30_000;
/** At most this many snapshots over open sockets in `RESYNC_WINDOW_MS`; more is a loss. */
const MAX_RESYNCS = 6;
const RESYNC_WINDOW_MS = 60_000;

export interface LinkRecord {
  /** The other hub's origin: `https:`, or `http:` for a loopback name; null: it has none. */
  origin?: string | null;
  /** FB-116: the roads through other hubs, as the core has them. */
  roads?: ViaRoad[];
  deviceId: string;
  privateKeyJwk: JsonWebKey;
  coreId: string;
}

export interface SocketLike {
  send(data: string): void;
  close(code?: number): void;
  addEventListener(type: string, listener: (event: never) => void): void;
}

export interface LinkDeps {
  fetch?: typeof fetch;
  /** `options` only on a road through other hubs. */
  WebSocket?: new (
    url: string,
    options?: { headers: Record<string, string> },
  ) => SocketLike;
  /** FB-116: a gateway refused; the core is to sign in there again and send the roads. */
  renewRoad?: (via: string[]) => void;
  now?: () => number;
  timers?: Timers;
}

export interface LinkOptions extends LinkDeps {
  record: LinkRecord;
  /** This hub's version, checked against the other hub's `minClientVersion`. */
  clientVersion: string;
  /** The last known clock offset, until the first snapshot measures it. */
  clockOffsetMs?: number;
}

export interface LinkRequest {
  method?: string;
  body?: unknown;
  /** Default true: a user waits for it; false for background reads. */
  interactive?: boolean;
  /**
   * An answer to a request, or the content it needs: waits for no other request. Six slow reads
   * would else hold it past the time the user is told that it failed.
   */
  urgent?: boolean;
  /** The whole time from the call on: a request that waited this long is never sent. */
  timeoutMs?: number;
  /**
   * Called right before this request's bytes leave. A request that failed without it was never
   * sent; after it, nobody knows whether the other hub got it.
   */
  onSend?: () => void;
}

type Lane = "interactive" | "background" | null;

/** The computer's own word that our pairing is over: not an error code that only reads so. */
class PairingRefused extends LinkError {
  constructor() {
    super("unpaired");
  }
}

function versionNumbers(version: string): number[] {
  return (version.split(/[-+]/)[0] ?? "").split(".").map((part) => Number(part) || 0);
}

export function newerVersion(a: string, b: string): boolean {
  const left = versionNumbers(a);
  const right = versionNumbers(b);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  return false;
}

interface Meta {
  apiVersion: number;
  minClientVersion: string;
  coreVersion: string;
  epoch: string;
  features: string[];
  os: MachineLinkStatus["os"];
  remoteOrigin: string | null;
}

function readMeta(body: unknown): Meta {
  const meta = body as Record<string, unknown> | null;
  if (
    typeof meta?.apiVersion !== "number" ||
    typeof meta.coreVersion !== "string" ||
    typeof meta.minClientVersion !== "string" ||
    typeof meta.epoch !== "string"
  ) {
    throw new LinkError("bad_answer");
  }
  const os = CoreOs.safeParse(meta.os);
  return {
    apiVersion: meta.apiVersion,
    minClientVersion: meta.minClientVersion,
    coreVersion: meta.coreVersion.slice(0, 64),
    epoch: meta.epoch,
    features: (Array.isArray(meta.features) ? meta.features : [])
      .filter((feature): feature is string => typeof feature === "string" && feature.length <= 64)
      .slice(0, 32),
    os: os.success ? os.data : null,
    // Its own word about where its page is; only a pure page address is passed on.
    remoteOrigin: hubPageOrigin(meta.remoteOrigin),
  };
}

function base64url(bytes: ArrayBuffer): string {
  return Buffer.from(bytes).toString("base64url");
}

export class RemoteLink {
  private readonly options: LinkOptions;
  private readonly fetchFn: typeof fetch;
  private readonly Socket: NonNullable<LinkDeps["WebSocket"]>;
  private readonly now: () => number;
  private readonly timers: Timers;
  private readonly limiter = new Limiter(MAX_REQUESTS);
  private readonly mirror = new Mirror();
  private readonly stateListeners = new Set<(status: MachineLinkStatus) => void>();
  private readonly changeListeners = new Set<(change: MirrorChange) => void>();
  private readonly frameListeners = new Set<(frame: unknown) => void>();
  private readonly socketListeners = new Set<() => void>();
  private readonly lifetime = new AbortController();

  private current: MachineLinkStatus;
  private stopped = true;
  /** Bumped by every new attempt and every loss: work of an older one stops. */
  private gen = 0;
  private attempt = 0;
  private abort: AbortController | null = null;
  private socket: SocketLike | null = null;
  private ready = false;
  private token: string | null = null;
  private tokenAt = 0;
  private signing: Promise<string> | null = null;
  private key: Promise<CryptoKey> | null = null;
  private metaEpoch: string | null = null;
  private lastSeen: number | null = null;
  private lastReauthAt: number | null = null;
  private lastGateAt: number | null = null;
  /** Events that arrive while a new snapshot is read; null: none is being read. */
  private buffer: EventEnvelope[] | null = null;
  /** The size of `buffer`, as text. */
  private buffered = 0;
  private resyncAgain = false;
  /** `ready` named another epoch: a `resync` must follow, or the next ping asks itself. */
  private resyncDue = false;
  private resyncs: number[] = [];
  private onlineAt: number | null = null;
  private offsetMs: number;
  private retryTimer: unknown = null;
  private pingTimer: unknown = null;
  private pongTimer: unknown = null;
  private graceTimer: unknown = null;
  private probeTimer: unknown = null;
  private origin: string | null;
  private vias: ViaRoad[];
  /** The road that requests take now. */
  private road: Road | null;
  /** An attempt is going through the roads; it decides what a refusal means. */
  private trying = false;
  private readonly renewals = new Map<string, Promise<void>>();
  /** Told when the roads arrive. */
  private readonly roadWaits = new Set<() => void>();

  constructor(options: LinkOptions) {
    this.options = options;
    this.fetchFn = options.fetch ?? fetch;
    this.Socket = options.WebSocket ?? (WebSocket as unknown as NonNullable<LinkDeps["WebSocket"]>);
    this.origin = options.record.origin ?? null;
    this.vias = options.record.roads ?? [];
    this.road = roadsOf(this.origin, this.vias)[0] ?? null;
    this.now = options.now ?? Date.now;
    this.timers = options.timers ?? SYSTEM_TIMERS;
    this.offsetMs = options.clockOffsetMs ?? 0;
    this.current = {
      link: "connecting",
      since: new Date(this.now()).toISOString(),
      lastSeenAt: null,
      version: null,
      os: null,
    };
  }

  // --- reads ------------------------------------------------------------------------------

  get status(): MachineLinkStatus {
    return this.current;
  }

  /** What the other hub says it can do; empty until its meta was read. */
  get features(): readonly string[] {
    return this.current.features ?? [];
  }

  /** The mirror; null until the first snapshot. It stays, unchanged, while the link is down. */
  get state(): RemoteState | null {
    return this.mirror.state;
  }

  /**
   * A session the other hub just answered a command with (FB-83 R5): in the mirror before its
   * event, so it is not taken for a session that is gone. An older state than the mirror's own
   * is not kept. Null: it cannot be read, or nothing was read from there yet.
   */
  adoptSession(raw: unknown): Session | null {
    const parsed = tolerantParse(Session, raw);
    if (parsed === null) return null;
    return this.mirror.adoptSession(shiftTimes(parsed, this.offsetMs));
  }

  /** How far the other hub's clock runs ahead; 0 within the tolerance. */
  get clockOffsetMs(): number {
    return this.offsetMs;
  }

  onStatus(listener: (status: MachineLinkStatus) => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  onChange(listener: (change: MirrorChange) => void): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  /** Socket frames that are neither events nor control (conversation frames), unparsed. */
  onFrame(listener: (frame: unknown) => void): () => void {
    this.frameListeners.add(listener);
    return () => this.frameListeners.delete(listener);
  }

  /** A new socket is ready, also after a silent sign-in: what was subscribed on the old one is gone. */
  onSocket(listener: () => void): () => void {
    this.socketListeners.add(listener);
    return () => this.socketListeners.delete(listener);
  }

  /**
   * A project the other hub just answered with: in the mirror before its event, so the next
   * complete report does not leave it out (FB-104).
   */
  adoptProject(project: Project): void {
    const change = this.mirror.apply(EventTypes.projectRegistered, { project });
    if (change) this.changed(change);
  }

  // --- control ----------------------------------------------------------------------------

  start(): void {
    if (!this.stopped || this.lifetime.signal.aborted) return;
    this.stopped = false;
    this.armGrace();
    void this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.gen += 1;
    this.lifetime.abort();
    this.drop();
    this.clearTimer("retryTimer");
    this.clearTimer("graceTimer");
    for (const done of [...this.roadWaits]) done();
  }

  /**
   * FB-116: the roads as the core has them now. A link on a road that is gone takes another one;
   * one that is down dials at once.
   */
  setRoads(origin: string | null, vias: ViaRoad[]): void {
    const before = JSON.stringify(roadsOf(this.origin, this.vias));
    const newAddress = origin !== this.origin;
    this.origin = origin;
    this.vias = vias;
    for (const done of [...this.roadWaits]) done();
    const roads = roadsOf(origin, vias);
    const same = roads.find((road) => this.road && roadKey(road) === roadKey(this.road));
    // New tokens for the road in use.
    if (same) this.road = same;
    if (this.stopped || this.trying || this.current.link === "unpaired") return;
    if (this.ready) {
      if (!same) void this.connect();
      // An address it did not have is asked at once.
      else if (newAddress) void this.probe();
      else this.armProbe();
    } else if (JSON.stringify(roads) !== before) {
      this.attempt = 0;
      void this.connect();
    }
  }

  /** The computer woke, or the user asks: ping a ready socket, else dial now. */
  wake(): void {
    if (this.stopped) return;
    if (this.ready) {
      this.ping();
      void this.probe();
      return;
    }
    this.attempt = 0;
    void this.connect();
  }

  /** Sends a client frame on the ready socket; false when there is none. */
  send(frame: ClientFrame): boolean {
    if (!this.ready || !this.socket) return false;
    this.socket.send(JSON.stringify(frame));
    return true;
  }

  /**
   * An authenticated request to the other hub, at most `MAX_REQUESTS` at once besides the
   * urgent ones. Any status is returned; a `LinkError` when there is no answer or the link cannot
   * be used.
   */
  async request(path: string, request: LinkRequest = {}): Promise<HttpResponse> {
    if (this.stopped) throw new LinkError("stopped");
    const { link } = this.current;
    if (link === "unpaired" || link === "outdated" || link === "main_outdated") {
      throw new LinkError(link);
    }
    return this.authed(path, request, this.lifetime.signal);
  }

  // --- byte transfers (FB-83 R6) ------------------------------------------------------------

  /**
   * What a request made outside the link needs: the origin and a token. A body that is streamed
   * cannot be sent a second time after a 401, so a token near its end is renewed beforehand.
   */
  async streamAuth(): Promise<{
    origin: string;
    headers: Record<string, string>;
    token: string;
  }> {
    if (this.stopped) throw new LinkError("stopped");
    const { link } = this.current;
    if (link === "unpaired" || link === "outdated" || link === "main_outdated") {
      throw new LinkError(link);
    }
    if (this.token !== null && this.now() - this.tokenAt >= TOKEN_RENEW_MS) this.token = null;
    const token = this.token ?? (await this.signIn(this.lifetime.signal));
    const road = this.road;
    if (road === null) throw new LinkError("unreachable");
    return { origin: road.base, headers: gateHeaders(road), token };
  }

  /** A gateway refused a transfer made outside the link. */
  async renewGate(): Promise<void> {
    if (this.road) await this.renew(this.road);
  }

  /** The other hub did not accept this token: the next request signs in again. */
  forgetToken(token: string): void {
    if (this.token === token) this.token = null;
  }

  // --- requests ---------------------------------------------------------------------------

  /** Asks the core for new roads and waits for them; one question at a time for each road. */
  private renew(road: Road): Promise<void> {
    if (road.via.length === 0 || !this.options.renewRoad) return Promise.resolve();
    const key = roadKey(road);
    let renewal = this.renewals.get(key);
    if (!renewal) {
      renewal = new Promise<void>((resolve) => {
        const done = () => {
          this.timers.clearTimeout(timer);
          this.roadWaits.delete(done);
          this.renewals.delete(key);
          resolve();
        };
        const timer = this.timers.setTimeout(done, RENEW_WAIT_MS);
        this.roadWaits.add(done);
      });
      this.renewals.set(key, renewal);
      this.options.renewRoad(road.via);
    }
    return renewal;
  }

  /**
   * One request over the road in use. A gateway's refusal is met with one renewal of its token
   * (nothing was carried then, so it is safe to send again); else there is no answer.
   */
  private async carried(path: string, request: HttpRequest): Promise<HttpResponse> {
    for (let renewed = false; ; renewed = true) {
      const road = this.road;
      if (road === null) throw new LinkError("unreachable");
      const response = await httpRequest(this.fetchFn, this.timers, `${road.base}${path}`, {
        ...request,
        headers: gateHeaders(road),
      });
      if (road.via.length === 0 || !refusedByGateway(response)) return response;
      const early = response.status === 401 || response.status === 403;
      if (renewed || !early) throw new LinkError("unreachable");
      await this.renew(road);
      if (request.signal?.aborted) throw new LinkError("stopped");
    }
  }

  /**
   * `lane` null: the link's own sign-in and snapshot, and what is urgent. They wait for no slot,
   * or requests that hang on a frozen hub would keep the link from dialling again.
   * `until`: the time after which it is not sent any more.
   */
  private async http(
    path: string,
    request: HttpRequest,
    lane: Lane,
    until = Number.POSITIVE_INFINITY,
    onSend?: () => void,
  ): Promise<HttpResponse> {
    const send = async () => {
      if (request.signal?.aborted) throw new LinkError("stopped");
      const left = until - this.now();
      if (left <= 0) throw new LinkError("timeout");
      onSend?.();
      const response = await this.carried(path, {
        ...request,
        timeoutMs: Math.min(request.timeoutMs, left),
      });
      // A 502 is the tunnel's answer, not the hub's.
      if (response.status < 500) this.lastSeen = this.now();
      return response;
    };
    return lane === null ? send() : this.limiter.run(lane === "interactive", send);
  }

  private async authed(
    path: string,
    request: LinkRequest,
    signal: AbortSignal,
    lane: Lane = request.urgent
      ? null
      : request.interactive === false
        ? "background"
        : "interactive",
  ): Promise<HttpResponse> {
    const timeoutMs = request.timeoutMs ?? REQUEST_TIMEOUT_MS;
    const until = this.now() + timeoutMs;
    for (let attempt = 0; ; attempt += 1) {
      const token = this.token ?? (await this.signIn(signal));
      const response = await this.http(
        path,
        {
          method: request.method ?? "GET",
          ...(request.body === undefined ? {} : { body: request.body }),
          token,
          timeoutMs,
          signal,
        },
        lane,
        until,
        request.onSend,
      );
      if (response.status !== 401 || attempt > 0) return response;
      // Expired, or the other core restarted and forgot it.
      if (this.token === token) this.token = null;
    }
  }

  /** One sign-in at a time; every caller shares it. */
  private signIn(signal: AbortSignal): Promise<string> {
    if (this.signing) return this.signing;
    const signing = this.doSignIn(signal);
    this.signing = signing;
    const done = () => {
      if (this.signing === signing) this.signing = null;
    };
    signing.then(done, done);
    return signing;
  }

  private refused(response: HttpResponse): LinkError {
    const code = errorCodeOf(response);
    if (code === "device_unknown" || code === "signature_invalid") {
      this.refusedPairing();
      return new PairingRefused();
    }
    return new LinkError(response.status >= 500 ? "unreachable" : code);
  }

  private async doSignIn(signal: AbortSignal): Promise<string> {
    const { deviceId, privateKeyJwk } = this.options.record;
    const post = (path: string, body: unknown) =>
      this.http(path, { method: "POST", body, timeoutMs: REQUEST_TIMEOUT_MS, signal }, null);
    const challenge = await post("/api/v1/auth/challenge", { deviceId });
    if (challenge.status !== 200) throw this.refused(challenge);
    const nonce = (challenge.body as { nonce?: unknown } | null)?.nonce;
    if (typeof nonce !== "string") throw new LinkError("bad_answer");
    this.key ??= crypto.subtle.importKey(
      "jwk",
      privateKeyJwk,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign"],
    );
    const signature = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      await this.key,
      new TextEncoder().encode(authChallengeMessage(deviceId, nonce)),
    );
    const answer = await post("/api/v1/auth/token", {
      deviceId,
      nonce,
      signature: base64url(signature),
    });
    if (answer.status !== 200) throw this.refused(answer);
    const token = (answer.body as { token?: unknown } | null)?.token;
    if (typeof token !== "string") throw new LinkError("bad_answer");
    this.token = token;
    this.tokenAt = this.now();
    return token;
  }

  // --- the connection ---------------------------------------------------------------------

  /** One attempt: the roads in turn, the computer's own address first. */
  private async connect(): Promise<void> {
    if (this.stopped) return;
    this.drop();
    this.clearTimer("retryTimer");
    this.gen += 1;
    const gen = this.gen;
    const abort = new AbortController();
    this.abort = abort;
    const { signal } = abort;
    const roads = roadsOf(this.origin, this.vias);
    this.trying = true;
    let refused = false;
    for (const road of roads) {
      this.road = road;
      // A sign-in under way was for the road before.
      this.signing = null;
      try {
        const short = road.via.length === 0 && roads.length > 1;
        await this.dial(gen, signal, short ? DIRECT_TIMEOUT_MS : REQUEST_TIMEOUT_MS);
        if (gen === this.gen) this.trying = false;
        return;
      } catch (error) {
        if (gen !== this.gen) return;
        // Through a gateway it is surely that computer's own word; at an address another
        // computer may have taken, only when there is no other road to ask.
        if (error instanceof PairingRefused) {
          refused ||= road.via.length > 0 || roads.length === 1;
        }
      }
    }
    this.trying = false;
    if (refused) this.becomeUnpaired();
    else this.failed(gen);
  }

  private async dial(gen: number, signal: AbortSignal, timeoutMs: number): Promise<void> {
    const answer = await this.http("/api/meta", { method: "GET", timeoutMs, signal }, null);
    if (gen !== this.gen) return;
    if (answer.status !== 200) throw new LinkError("unreachable");
    const meta = readMeta(answer.body);
    const facts = {
      version: meta.coreVersion,
      os: meta.os,
      features: meta.features,
      remoteOrigin: meta.remoteOrigin,
    };
    if (meta.apiVersion > 1 || newerVersion(meta.minClientVersion, this.options.clientVersion)) {
      this.unusable("main_outdated", facts);
      return;
    }
    if (!meta.features.includes(CORE_LINK_FEATURE)) {
      this.unusable("outdated", facts);
      return;
    }
    this.current = { ...this.current, ...facts };
    // A restarted core forgot its tokens.
    if (this.metaEpoch !== meta.epoch) this.token = null;
    this.metaEpoch = meta.epoch;
    if (this.mirror.state?.epoch !== meta.epoch) await this.readSnapshot(gen, signal);
    else if (this.token === null) await this.signIn(signal);
    if (gen !== this.gen) return;
    this.openSocket(gen);
  }

  /** The computer's own refusal outside an attempt: another road may still know better. */
  private refusedPairing(): void {
    if (this.trying) return;
    if (this.road?.via.length === 0 && this.vias.length > 0) this.lost();
    else this.becomeUnpaired();
  }

  private armProbe(): void {
    this.clearTimer("probeTimer");
    if (!this.origin || !this.road?.via.length) return;
    this.probeTimer = this.timers.setTimeout(() => {
      this.probeTimer = null;
      void this.probe();
    }, PROBE_MS);
  }

  /** On a road through others: back to its own address once that answers as the same hub. */
  private async probe(): Promise<void> {
    const { origin, gen } = this;
    if (!this.ready || !origin || !this.road?.via.length) return;
    this.clearTimer("probeTimer");
    let epoch: string | null = null;
    try {
      const answer = await httpRequest(this.fetchFn, this.timers, `${origin}/api/meta`, {
        method: "GET",
        timeoutMs: DIRECT_TIMEOUT_MS,
        signal: this.lifetime.signal,
      });
      if (answer.status === 200) epoch = readMeta(answer.body).epoch;
    } catch {
      epoch = null;
    }
    if (gen !== this.gen) return;
    // Nothing is waited for: what was sent finishes on the connection it took.
    if (epoch !== null && epoch === this.mirror.state?.epoch) void this.connect();
    else this.armProbe();
  }

  private async readSnapshot(gen: number, signal: AbortSignal): Promise<void> {
    const sentAt = this.now();
    const answer = await this.authed("/api/v1/snapshot", {}, signal, null);
    const receivedAt = this.now();
    if (gen !== this.gen) return;
    if (answer.status !== 200) throw this.refused(answer);
    const coreId = Mirror.coreIdOf(answer.body);
    if (coreId === null) throw new LinkError("bad_answer");
    // Another computer (or a reset one) answers at this address: our pairing is not with it.
    if (coreId !== this.options.record.coreId) {
      this.refusedPairing();
      throw new PairingRefused();
    }
    const generatedAt = (answer.body as { generatedAt?: unknown }).generatedAt;
    const ahead = Date.parse(String(generatedAt)) - (sentAt + receivedAt) / 2;
    const offsetMs = Math.abs(ahead) > CLOCK_TOLERANCE_MS ? Math.round(ahead) : 0;
    if (!this.mirror.load(answer.body, offsetMs)) throw new LinkError("bad_answer");
    // Always the one the mirror's times were shifted by.
    this.offsetMs = offsetMs;
    this.changed({ kind: "snapshot" });
    this.named();
  }

  private openSocket(gen: number): void {
    const road = this.road;
    if (road === null) throw new LinkError("unreachable");
    const url = `${road.base}/api/v1/events`.replace(/^http/, "ws");
    const socket =
      road.gate === null
        ? new this.Socket(url)
        : new this.Socket(url, { headers: gateHeaders(road) });
    this.socket = socket;
    const mine = () => gen === this.gen && this.socket === socket;
    // No `ready` in time: the other side does not answer.
    this.armPong(gen);
    socket.addEventListener("open", () => {
      if (!mine()) return;
      const state = this.mirror.state;
      socket.send(
        JSON.stringify({
          op: "auth",
          token: this.token ?? "",
          ...(state ? { resume: { epoch: state.epoch, seq: state.seq } } : {}),
        } satisfies ClientFrame),
      );
    });
    socket.addEventListener("message", (event: never) => {
      if (!mine()) return;
      try {
        this.onMessage(gen, (event as { data: unknown }).data);
      } catch {
        // Nothing the other hub sends may end the worker.
        if (mine()) this.lost();
      }
    });
    socket.addEventListener("close", (event: never) => {
      const { code, reason } = event as { code: number; reason?: string };
      if (mine()) this.onClose(code, reason ?? "");
    });
    socket.addEventListener("error", () => {});
  }

  private onMessage(gen: number, data: unknown): void {
    if (typeof data !== "string" || data.length > MAX_RESPONSE_BYTES) {
      this.lost();
      return;
    }
    this.lastSeen = this.now();
    // Until `ready`, other frames do not count: the wait for it goes on.
    if (this.ready) this.clearTimer("pongTimer");
    let json: unknown;
    try {
      json = JSON.parse(data);
    } catch {
      return;
    }
    // A newer hub may name a reason this one does not know: a resync is a resync.
    if ((json as { op?: unknown } | null)?.op === "resync") {
      if (this.ready) void this.resync(gen);
      return;
    }
    const control = ControlFrame.safeParse(json);
    if (control.success) {
      const frame = control.data;
      if (frame.op === "ping") this.socket?.send(JSON.stringify({ op: "pong" }));
      else if (frame.op === "ready" && !this.ready) {
        this.ready = true;
        this.clearTimer("pongTimer");
        this.schedulePing(gen);
        // Another epoch: a `resync` follows, and the snapshot after it.
        if (frame.epoch === this.mirror.state?.epoch) this.online();
        else this.resyncDue = true;
        for (const listener of this.socketListeners) listener();
      }
      return;
    }
    if (!this.ready) return;
    const event = EventEnvelope.safeParse(json);
    if (event.success) {
      if (this.buffer) {
        this.buffered += data.length;
        if (this.buffered > MAX_RESPONSE_BYTES) this.lost();
        else this.buffer.push(event.data);
      } else this.applyEvent(gen, event.data);
      return;
    }
    for (const listener of this.frameListeners) listener(json);
  }

  private applyEvent(gen: number, event: EventEnvelope): void {
    const state = this.mirror.state;
    if (state === null) return;
    if (event.epoch !== state.epoch) {
      void this.resync(gen);
      return;
    }
    // Holes are the other hub's filter; an old number was replayed twice.
    if (event.seq <= state.seq) return;
    state.seq = event.seq;
    const change = this.mirror.apply(event.type, event.data);
    if (change) this.changed(change);
    if (change && event.type === EventTypes.hubUpdated) this.named();
  }

  /** FB-126: the other computer's name as its snapshot and events give it. */
  private named(): void {
    const core = this.mirror.state?.core;
    if (!core?.deviceName) return;
    const deviceNameCustom = core.deviceNameCustom === true;
    this.set(this.current.link, { deviceName: core.deviceName, deviceNameCustom });
  }

  /** A new snapshot over the open socket; the events meanwhile are applied after it. */
  private async resync(gen: number): Promise<void> {
    if (this.buffer) {
      this.resyncAgain = true;
      return;
    }
    const signal = this.abort?.signal;
    if (!signal) return;
    const buffer: EventEnvelope[] = [];
    this.buffer = buffer;
    this.buffered = 0;
    this.resyncDue = false;
    try {
      do {
        this.resyncAgain = false;
        const at = this.now();
        this.resyncs = this.resyncs.filter((time) => Math.abs(at - time) < RESYNC_WINDOW_MS);
        if (this.resyncs.length >= MAX_RESYNCS) throw new LinkError("bad_answer");
        this.resyncs.push(at);
        await this.readSnapshot(gen, signal);
        if (gen !== this.gen) return;
      } while (this.resyncAgain);
      this.buffer = null;
      for (const event of buffer) {
        if (gen !== this.gen) return;
        this.applyEvent(gen, event);
      }
      if (gen !== this.gen) return;
      this.online();
    } catch {
      this.failed(gen);
    }
  }

  private onClose(code: number, reason: string): void {
    const road = this.road;
    if (road?.via.length && reason.startsWith(GATEWAY_REASON)) {
      this.gatewayClosed(road, code);
      return;
    }
    if (code === CloseCodes.revoked) {
      this.becomeUnpaired();
      return;
    }
    if (code === CloseCodes.unauthenticated) {
      this.token = null;
      const at = this.now();
      const again = this.lastReauthAt !== null && at - this.lastReauthAt < REAUTH_MS;
      this.lastReauthAt = at;
      if (!again) {
        void this.connect();
        return;
      }
    }
    this.lost();
  }

  /** The gateway ended it: about the road, so never `unpaired`. */
  private gatewayClosed(road: Road, code: number): void {
    const at = this.now();
    const again = this.lastGateAt !== null && at - this.lastGateAt < REAUTH_MS;
    this.lastGateAt = at;
    if (code !== CloseCodes.unauthenticated || again) {
      // The core learns at once that this road may be closed.
      void this.renew(road);
      this.lost();
      return;
    }
    // Its token ran out: a new one, and no loss is shown.
    this.drop();
    const gen = ++this.gen;
    void this.renew(road).then(() => {
      if (gen === this.gen && !this.stopped) void this.connect();
    });
  }

  // --- states -----------------------------------------------------------------------------

  private set(link: MachineLink, facts: Partial<MachineLinkStatus> = {}, since?: number): void {
    const next: MachineLinkStatus = {
      ...this.current,
      ...facts,
      link,
      since:
        link === this.current.link
          ? this.current.since
          : new Date(since ?? this.now()).toISOString(),
      lastSeenAt: this.lastSeen === null ? null : new Date(this.lastSeen).toISOString(),
    };
    const same =
      next.link === this.current.link &&
      next.version === this.current.version &&
      next.os === this.current.os &&
      next.deviceName === this.current.deviceName &&
      next.deviceNameCustom === this.current.deviceNameCustom &&
      next.roadCores?.join() === this.current.roadCores?.join() &&
      (next.roadCores === undefined) === (this.current.roadCores === undefined) &&
      next.features?.join() === this.current.features?.join() &&
      next.remoteOrigin === this.current.remoteOrigin;
    this.current = next;
    if (same) return;
    for (const listener of this.stateListeners) listener(next);
  }

  private changed(change: MirrorChange): void {
    for (const listener of this.changeListeners) listener(change);
  }

  private online(): void {
    this.onlineAt ??= this.now();
    this.clearTimer("graceTimer");
    this.set("online", { roadCores: this.road?.via ?? [] });
    this.armProbe();
  }

  private armGrace(): void {
    if (this.graceTimer !== null) return;
    this.graceTimer = this.timers.setTimeout(() => {
      this.graceTimer = null;
      // `since` stays the moment of the loss.
      this.current = { ...this.current, link: "offline" };
      for (const listener of this.stateListeners) listener(this.current);
    }, GRACE_MS);
  }

  private scheduleRetry(delayMs?: number): void {
    this.clearTimer("retryTimer");
    const delay = delayMs ?? BACKOFF_MS[Math.min(this.attempt, BACKOFF_MS.length - 1)] ?? 30_000;
    this.attempt += 1;
    this.retryTimer = this.timers.setTimeout(() => {
      this.retryTimer = null;
      void this.connect();
    }, delay);
  }

  /** An attempt failed; one that ended as `unpaired` is of an older `gen` by now. */
  private failed(gen: number): void {
    if (gen !== this.gen || this.stopped) return;
    this.lost();
  }

  /** The other hub does not answer (or stopped answering). */
  private lost(): void {
    this.gen += 1;
    this.drop();
    if (this.stopped) return;
    if (this.onlineAt !== null && this.now() - this.onlineAt >= STABLE_MS) this.attempt = 0;
    this.onlineAt = null;
    if (this.current.link !== "offline") {
      if (this.current.link !== "connecting") this.set("connecting");
      this.armGrace();
    }
    this.scheduleRetry();
  }

  /** It answers, but the versions do not fit; it is asked again, it may get updated. */
  private unusable(link: "outdated" | "main_outdated", facts: Partial<MachineLinkStatus>): void {
    this.gen += 1;
    this.drop();
    this.onlineAt = null;
    this.clearTimer("graceTimer");
    this.set(link, facts);
    this.scheduleRetry(BACKOFF_MS.at(-1));
  }

  private becomeUnpaired(): void {
    this.gen += 1;
    this.drop();
    this.onlineAt = null;
    this.token = null;
    this.clearTimer("retryTimer");
    this.clearTimer("graceTimer");
    this.set("unpaired");
  }

  /** Lets go of the socket and of the requests of the current attempt. */
  private drop(): void {
    this.ready = false;
    this.trying = false;
    this.clearTimer("probeTimer");
    this.buffer = null;
    this.resyncAgain = false;
    this.resyncDue = false;
    this.abort?.abort();
    this.abort = null;
    // The next attempt must not share a sign-in that was just aborted.
    this.signing = null;
    // A frozen peer never answers a close, so nothing waits for it.
    const socket = this.socket;
    this.socket = null;
    socket?.close(1000);
    this.clearTimer("pingTimer");
    this.clearTimer("pongTimer");
  }

  private schedulePing(gen: number): void {
    this.clearTimer("pingTimer");
    this.pingTimer = this.timers.setTimeout(() => {
      this.pingTimer = null;
      if (gen !== this.gen) return;
      if (this.resyncDue) void this.resync(gen);
      this.ping();
      this.schedulePing(gen);
    }, PING_MS);
  }

  private ping(): void {
    if (!this.socket) return;
    this.socket.send(JSON.stringify({ op: "ping" }));
    this.armPong(this.gen);
  }

  private armPong(gen: number): void {
    if (this.pongTimer !== null) return;
    this.pongTimer = this.timers.setTimeout(() => {
      this.pongTimer = null;
      if (gen === this.gen) this.lost();
    }, PONG_MS);
  }

  private clearTimer(
    name: "retryTimer" | "pingTimer" | "pongTimer" | "graceTimer" | "probeTimer",
  ): void {
    if (this[name] !== null) this.timers.clearTimeout(this[name]);
    this[name] = null;
  }
}
