/**
 * The push sender (AD-74): one Web Push per attention request still open after `pushDelayMs`,
 * per subscribed device, content-free. It receives request ids and opening times only, never an
 * `AttentionSummary`, so nothing about the session, project or prompt can reach a push.
 *
 * It does not rely on the resolve event: when the delay ends it asks `openRequests` whether the
 * request is still open. Endpoints, subscription keys, the VAPID private key and `web-push`
 * error objects (they carry the endpoint) are never logged; a log line holds `deviceId` and the
 * HTTP status or error code.
 */
import { randomBytes } from "node:crypto";
import { EventTypes, isAccountAlert, type PushPayload, type Session } from "@agent-hub/contract";
import webpush from "web-push";
import type { EventBus } from "../../events/bus.ts";
import type { Logger } from "../../log.ts";
import type { PushRow } from "../../store/push.ts";
import { buildPayload } from "./payload.ts";
import type { VapidKeys } from "./vapid.ts";

/** A failed attempt is repeated once after this long (AD-74). */
export const RETRY_MS = 30_000;
/** At boot, a request opened within this window gets its push scheduled again. */
export const RESTART_WINDOW_MS = 60_000;
/** One attempt gives up after this long. */
export const SEND_TIMEOUT_MS = 10_000;
/** VAPID `sub`: non-identifying (the TLD `.invalid` never resolves). */
export const VAPID_SUBJECT = "mailto:agent-hub@localhost.invalid";

/** What one attempt left: delivered, or a status or error code. 404 and 410 mean it is gone. */
export type SendOutcome = { ok: true } | { ok: false; status: number | null; code: string };

export interface PushTarget {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export type PushSend = (target: PushTarget, payload: PushPayload) => Promise<SendOutcome>;

/** The subscription rows the sender reads and updates (the SQLite store in production). */
export interface PushStore {
  list(): PushRow[];
  get(deviceId: string): PushRow | null;
  /** Each acts only on the row still holding `endpoint`; `remove` says whether it deleted one. */
  ok(deviceId: string, endpoint: string, at: number): void;
  failed(deviceId: string, endpoint: string, at: number): void;
  remove(deviceId: string, endpoint: string): boolean;
}

export interface Timers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export const realTimers: Timers = {
  set: (fn, ms) => {
    const handle = setTimeout(fn, ms);
    handle.unref();
    return handle;
  },
  clear: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

export interface OpenRequest {
  id: string;
  openedAt: number;
  /** The request's project is inactive (FB-18): never pushed. Only a boolean crosses. */
  quiet?: boolean;
  /** FB-83: its computer cannot be reached now: no push until it can, then at once. */
  away?: boolean;
}

/** FB-95: a provider with a session that has an account alert; only a boolean of its project. */
export interface AccountAlert {
  provider: string;
  /** The session's project is inactive (FB-18): it never triggers a push. */
  quiet: boolean;
}

export interface PushSenderOptions {
  /** Open attention requests: ids and opening times only. */
  openRequests: () => OpenRequest[];
  /** FB-95: the roster's sessions that have an account alert now; absent: no account push. */
  accountAlerts?: () => AccountAlert[];
  store: PushStore;
  send: PushSend;
  /** Checked again before each send (scheme, host, length). */
  endpointOk: (endpoint: string) => boolean;
  /** A row was deleted by a 404/410 answer (emits `device.updated`). */
  onRemoved: (deviceId: string) => void;
  timers: Timers;
  now: () => number;
  delayMs: number;
  retryMs?: number;
  restartWindowMs?: number;
  log: Logger;
}

export class PushSender {
  private readonly options: PushSenderOptions;
  /** Requests already scheduled or sent (pruned to the open ones on every scan). */
  private readonly known = new Set<string>();
  private readonly waiting = new Map<string, unknown>();
  /** FB-83: requests whose push is due, held until their computer can be reached again. */
  private readonly deferred = new Set<string>();
  private readonly retries = new Set<unknown>();
  /** FB-95: providers whose account alert was pushed (or was there at boot) and no turn has ended well since. */
  private readonly accountPushed = new Set<string>();
  private readonly accountWaiting = new Map<string, unknown>();
  /** FB-95: the last state of each session seen on the bus (a turn end is working/waiting → idle). */
  private readonly states = new Map<string, string>();
  private readonly unsubscribes: Array<() => void> = [];
  private stopped = false;

  constructor(options: PushSenderOptions) {
    this.options = options;
  }

  /**
   * Reads the open requests once, after the boot reconcile (which settles requests answered
   * while the core was down); `bootAt` is the time the core started, so a request opened during
   * the reconcile still counts as recent. One that opened before the restart window already had
   * its push (or deliberately none); a younger one is scheduled again (same tag, so it replaces
   * the first).
   */
  start(bootAt: number = this.options.now()): void {
    const { openRequests, restartWindowMs = RESTART_WINDOW_MS } = this.options;
    const at = bootAt;
    for (const request of openRequests()) {
      this.known.add(request.id);
      if (at - request.openedAt <= restartWindowMs) this.schedule(request);
    }
    // FB-95: an alert stored before the restart had its push already.
    for (const alert of this.accountAlertsNow()) {
      if (!alert.quiet) this.accountPushed.add(alert.provider);
    }
  }

  /** Scans on `attention.opened`, `.updated`, `.resolved` and a reconcile's release (bus held). */
  watch(bus: EventBus): void {
    this.unsubscribes.push(
      bus.subscribe((event) => {
        if (
          event.type === EventTypes.attentionOpened ||
          event.type === EventTypes.attentionUpdated ||
          event.type === EventTypes.attentionResolved
        ) {
          this.scan();
        } else if (
          event.type === EventTypes.sessionAdded ||
          event.type === EventTypes.sessionUpdated
        ) {
          this.sessionSeen((event.data as { session: Session }).session);
        } else if (event.type === EventTypes.sessionRemoved) {
          this.states.delete((event.data as { sessionId: string }).sessionId);
        }
      }),
      bus.onControl(() => this.scan()),
    );
  }

  /** Schedules every open request not seen yet, and forgets the ones that closed. */
  scan(): void {
    if (this.stopped) return;
    let open: OpenRequest[];
    try {
      open = this.options.openRequests();
    } catch (error) {
      this.options.log.error("push_scan_failed", { name: errorName(error) });
      return;
    }
    const openIds = new Set(open.map((request) => request.id));
    for (const id of [...this.known]) {
      if (openIds.has(id)) continue;
      this.known.delete(id);
      const handle = this.waiting.get(id);
      if (handle !== undefined) this.options.timers.clear(handle);
      this.waiting.delete(id);
      this.deferred.delete(id);
    }
    for (const request of open) {
      if (this.deferred.has(request.id) && !request.away) {
        this.deferred.delete(request.id);
        this.schedule(request);
      }
      if (this.known.has(request.id)) continue;
      this.known.add(request.id);
      this.schedule(request);
    }
  }

  /**
   * FB-95: one `account` push per provider when a session of an active project gets an account
   * alert, after `pushDelayMs`, if some session of the provider still has one then. Not again
   * until a turn of that provider ends with no account alert (a retry clears the alert and sets
   * it again: that is no new alert). Only ids, states and alerts of the roster are read.
   */
  private sessionSeen(session: Session): void {
    if (this.stopped) return;
    const provider = session.provider ?? "";
    const before = this.states.get(session.sessionId);
    this.states.set(session.sessionId, session.state);
    const turnEnded = (before === "working" || before === "waiting") && session.state === "idle";
    // An old host sends no error code, so a generic `turn_error` does not prove the sign-in works.
    if (turnEnded && session.alert === null) this.accountPushed.delete(provider);
    if (!isAccountAlert(session.alert)) return;
    if (this.accountPushed.has(provider)) return;
    if (!this.accountAlertsNow().some((alert) => alert.provider === provider && !alert.quiet)) {
      return;
    }
    this.accountPushed.add(provider);
    const handle = this.options.timers.set(() => {
      this.accountWaiting.delete(provider);
      this.fireAccount(provider);
    }, this.options.delayMs);
    this.accountWaiting.set(provider, handle);
  }

  private accountAlertsNow(): AccountAlert[] {
    try {
      return this.options.accountAlerts?.() ?? [];
    } catch {
      return [];
    }
  }

  private accountOpen(provider: string): boolean {
    return this.accountAlertsNow().some((alert) => alert.provider === provider);
  }

  private fireAccount(provider: string): void {
    if (this.stopped) return;
    if (!this.accountOpen(provider)) {
      // Nothing to say any more: a retry that fails again must push.
      this.accountPushed.delete(provider);
      return;
    }
    let rows: PushRow[];
    try {
      rows = this.options.store.list();
    } catch (error) {
      this.options.log.error("push_store_failed", { name: errorName(error) });
      return;
    }
    // A random id: nothing of the session, project or provider is in the push.
    const id = `acc_${randomBytes(12).toString("hex")}`;
    for (const row of rows) {
      void this.attempt(row.deviceId, id, 0, "account", () => this.accountOpen(provider));
    }
  }

  /** One `t: test` push to `deviceId`: a single attempt, no retry. */
  async sendTest(deviceId: string): Promise<{ delivered: boolean } | "not_subscribed"> {
    const row = this.options.store.get(deviceId);
    if (row === null) return "not_subscribed";
    const id = `tst_${randomBytes(12).toString("hex")}`;
    const outcome = await this.deliver(row, { v: 1, t: "test", id });
    return { delivered: outcome.ok };
  }

  stop(): void {
    this.stopped = true;
    for (const handle of this.waiting.values()) this.options.timers.clear(handle);
    for (const handle of this.retries) this.options.timers.clear(handle);
    for (const handle of this.accountWaiting.values()) this.options.timers.clear(handle);
    this.waiting.clear();
    this.deferred.clear();
    this.accountWaiting.clear();
    this.retries.clear();
    for (const unsubscribe of this.unsubscribes.splice(0)) unsubscribe();
  }

  private schedule(request: OpenRequest): void {
    // A quiet request is marked known but never timed, so reactivation cannot push it later.
    if (request.quiet) return;
    const wait = Math.max(0, request.openedAt + this.options.delayMs - this.options.now());
    const handle = this.options.timers.set(() => {
      this.waiting.delete(request.id);
      this.fire(request.id);
    }, wait);
    this.waiting.set(request.id, handle);
  }

  /** Whether the request may be pushed now; one whose computer is away is kept for its return. */
  private isOpen(id: string): boolean {
    try {
      const request = this.options.openRequests().find((one) => one.id === id);
      if (request === undefined || request.quiet === true) return false;
      if (request.away === true) this.deferred.add(id);
      return request.away !== true;
    } catch {
      return false;
    }
  }

  private fire(id: string): void {
    if (this.stopped || !this.isOpen(id)) return;
    let rows: PushRow[];
    try {
      rows = this.options.store.list();
    } catch (error) {
      this.options.log.error("push_store_failed", { name: errorName(error) });
      return;
    }
    for (const row of rows) {
      void this.attempt(row.deviceId, id, 0, "attention", () => this.isOpen(id));
    }
  }

  private async attempt(
    deviceId: string,
    id: string,
    retried: 0 | 1,
    type: "attention" | "account",
    stillOpen: () => boolean,
  ): Promise<void> {
    if (this.stopped) return;
    const row = this.safe(() => this.options.store.get(deviceId));
    if (!row) return;
    const outcome = await this.deliver(row, { v: 1, t: type, id });
    if (outcome.ok || this.stopped || retried === 1) return;
    if (outcome.status === 404 || outcome.status === 410) return;
    const handle = this.options.timers.set(() => {
      this.retries.delete(handle);
      if (this.stopped || !stillOpen()) return;
      if (!this.safe(() => this.options.store.get(deviceId))) return;
      void this.attempt(deviceId, id, 1, type, stillOpen);
    }, this.options.retryMs ?? RETRY_MS);
    this.retries.add(handle);
  }

  /** One send and its bookkeeping: counters, and the row's deletion on 404/410. */
  private async deliver(row: PushRow, payload: PushPayload): Promise<SendOutcome> {
    const { store, log, now } = this.options;
    let outcome: SendOutcome;
    if (!this.options.endpointOk(row.endpoint)) {
      outcome = { ok: false, status: null, code: "endpoint_invalid" };
    } else {
      try {
        outcome = await this.options.send(row, payload);
      } catch (error) {
        outcome = { ok: false, status: null, code: errorName(error) };
      }
    }
    if (this.stopped) return outcome;
    this.safe(() => {
      if (outcome.ok) {
        store.ok(row.deviceId, row.endpoint, now());
      } else if (outcome.status === 404 || outcome.status === 410) {
        if (store.remove(row.deviceId, row.endpoint)) this.options.onRemoved(row.deviceId);
      } else {
        store.failed(row.deviceId, row.endpoint, now());
      }
    });
    if (outcome.ok) {
      log.info("push_sent", { deviceId: row.deviceId, type: payload.t });
    } else {
      log.warn("push_failed", {
        deviceId: row.deviceId,
        type: payload.t,
        status: outcome.status,
        code: outcome.code,
      });
    }
    return outcome;
  }

  private safe<T>(fn: () => T): T | null {
    try {
      return fn();
    } catch (error) {
      this.options.log.error("push_store_failed", { name: errorName(error) });
      return null;
    }
  }
}

function errorName(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string") return code;
  return error instanceof Error ? error.name : "unknown";
}

/**
 * The real transport: `web-push` signs the VAPID token and encrypts (aes128gcm) the 128-byte
 * payload; no `topic`, urgency `high`, the configured TTL. The library does not follow
 * redirects, so a 3xx is a failure. Its error object carries the endpoint and is reduced to a
 * status and a code here.
 */
export function webPushSend(keys: VapidKeys, ttlSec: number): PushSend {
  const vapidDetails = {
    subject: VAPID_SUBJECT,
    publicKey: keys.publicKey,
    privateKey: keys.privateKey,
  };
  return async (target, payload) => {
    try {
      await webpush.sendNotification(
        { endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } },
        buildPayload(payload.t, payload.id),
        { TTL: ttlSec, urgency: "high", timeout: SEND_TIMEOUT_MS, vapidDetails },
      );
      return { ok: true };
    } catch (error) {
      const status = (error as { statusCode?: unknown } | null)?.statusCode;
      if (typeof status === "number") return { ok: false, status, code: `http_${status}` };
      return { ok: false, status: null, code: errorName(error) };
    }
  };
}
