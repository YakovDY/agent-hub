import {
  authChallengeMessage,
  type Device,
  ErrorCodes,
  type FormFactor,
} from "@agent-hub/contract";
import { ApiError, NetworkError } from "../api/client.ts";
import { pairDevice, requestChallenge, requestToken } from "../api/devices.ts";
import {
  type AlertsLayout,
  type DeviceRecord,
  type DeviceStore,
  indexedDbDeviceStore,
} from "./device-store.ts";

export type SessionState =
  | { status: "loading" }
  | { status: "unpaired" }
  | { status: "signing-in"; deviceName: string }
  | { status: "ready"; device: Device }
  | { status: "offline"; deviceName: string }
  /** Sign-in or the key store failed for another reason (e.g. `rate_limited`); retryable. */
  | { status: "failed"; deviceName: string | null; code: string };

/** The token is renewed this long after it was issued (it is valid 12 h). */
export const TOKEN_REFRESH_MS = 11 * 60 * 60_000;

export interface SessionDeps {
  store: DeviceStore;
  api: {
    pairDevice: typeof pairDevice;
    requestChallenge: typeof requestChallenge;
    requestToken: typeof requestToken;
  };
  subtle: SubtleCrypto;
  now: () => number;
}

function toBase64url(buffer: ArrayBuffer): string {
  let binary = "";
  for (const byte of new Uint8Array(buffer)) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function isAuthFailure(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 401 &&
    (error.code === ErrorCodes.tokenExpired || error.code === ErrorCodes.unauthenticated)
  );
}

export class NotPairedError extends Error {
  constructor() {
    super("This browser is not paired.");
    this.name = "NotPairedError";
  }
}

/**
 * This browser as a paired device: its key in IndexedDB, its bearer token in memory only.
 * All checks happen in the core; this only signs challenges and keeps the token fresh.
 */
export class Session {
  private state: SessionState = { status: "loading" };
  private record: DeviceRecord | null = null;
  private token: { value: string; expiresAt: number } | null = null;
  private signingIn: Promise<string> | null = null;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly deps: SessionDeps;

  constructor(deps: SessionDeps) {
    this.deps = deps;
  }

  getState = (): SessionState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private setState(state: SessionState): void {
    this.state = state;
    for (const listener of this.listeners) listener();
  }

  /**
   * Loads the stored device and signs in; with no record the state is `unpaired`. Never
   * rejects: every failure ends in a state the app renders (with a Retry where it helps).
   */
  async start(): Promise<void> {
    try {
      this.record = await this.deps.store.load();
    } catch {
      this.setState({ status: "failed", deviceName: null, code: "store_unavailable" });
      return;
    }
    if (!this.record) {
      this.setState({ status: "unpaired" });
      return;
    }
    try {
      await this.signIn();
    } catch {
      // The state already says what happened (unpaired, offline).
    }
  }

  /** Creates a non-extractable P-256 key, pairs it with `code`, stores it, signs in. */
  async pair(code: string, name: string, formFactor?: FormFactor): Promise<void> {
    const keyPair = (await this.deps.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const jwk = await this.deps.subtle.exportKey("jwk", keyPair.publicKey);
    const device = await this.deps.api.pairDevice({
      code,
      name,
      publicKey: { kty: "EC", crv: "P-256", x: jwk.x ?? "", y: jwk.y ?? "" },
      ...(formFactor === undefined ? {} : { formFactor }),
    });
    const record: DeviceRecord = {
      deviceId: device.deviceId,
      keyPair,
      name: device.name,
      pairedAt: device.createdAt,
    };
    await this.deps.store.save(record);
    this.record = record;
    this.token = null;
    await this.signIn();
  }

  /** Challenge, signature, token. One sign-in at a time; concurrent callers share it. */
  signIn(): Promise<string> {
    if (!this.signingIn) {
      this.signingIn = this.doSignIn().finally(() => {
        this.signingIn = null;
      });
    }
    return this.signingIn;
  }

  private async doSignIn(): Promise<string> {
    const record = this.record;
    if (!record) throw new NotPairedError();
    if (this.state.status !== "ready") {
      this.setState({ status: "signing-in", deviceName: record.name });
    }
    try {
      const { nonce } = await this.deps.api.requestChallenge(record.deviceId);
      const signature = await this.deps.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        record.keyPair.privateKey,
        new TextEncoder().encode(authChallengeMessage(record.deviceId, nonce)),
      );
      const issued = await this.deps.api.requestToken({
        deviceId: record.deviceId,
        nonce,
        signature: toBase64url(signature),
      });
      this.token = { value: issued.token, expiresAt: Date.parse(issued.expiresAt) };
      this.scheduleRefresh();
      this.setState({ status: "ready", device: issued.device });
      return issued.token;
    } catch (error) {
      if (error instanceof ApiError && error.code === ErrorCodes.deviceUnknown) {
        await this.forget();
      } else if (error instanceof NetworkError) {
        this.setState({ status: "offline", deviceName: record.name });
      } else if (this.state.status !== "ready") {
        const code = error instanceof ApiError ? error.code : "unknown";
        this.setState({ status: "failed", deviceName: record.name, code });
      }
      throw error;
    }
  }

  private scheduleRefresh(): void {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => {
      this.signIn().catch(() => {});
    }, TOKEN_REFRESH_MS);
  }

  /** A token that has not reached its end, signing in when there is none. */
  async getToken(): Promise<string> {
    if (this.token && this.deps.now() < this.token.expiresAt) return this.token.value;
    return this.signIn();
  }

  /** This device opted in to desktop notifications (E03 AD-57); absent in the record = off. */
  notifyEnabled(): boolean {
    return this.record?.notify === true;
  }

  /**
   * The opt-in as stored now: read from the device store, so a choice made in another window
   * of this browser applies without a reload. Rejects when the store fails.
   */
  async notifyStored(): Promise<boolean> {
    return (await this.deps.store.load())?.notify === true;
  }

  /**
   * Keeps the desktop notifications choice in the device record (the whole record is saved).
   * The choice changes only when the save succeeds.
   */
  async setNotify(on: boolean): Promise<void> {
    await this.patchStored((record) => ({ ...record, notify: on }));
  }

  /** Reads the stored record, changes it and saves it: never writes back a stale copy. */
  private async patchStored(change: (record: DeviceRecord) => DeviceRecord): Promise<void> {
    const stored = (await this.deps.store.load()) ?? this.record;
    if (!stored) throw new NotPairedError();
    const next = change(stored);
    await this.deps.store.save(next);
    this.record = next;
  }

  /** The alerts choice as stored now (another window may have changed it). */
  async alertsStored(): Promise<AlertsLayout | null> {
    return (await this.deps.store.load())?.alerts ?? null;
  }

  /** The layout this device turned push alerts on from; null when they are off (E06 AD-74). */
  alertsLayout(): AlertsLayout | null {
    return this.record?.alerts ?? null;
  }

  /**
   * Keeps the push alerts choice in the device record (the service worker reads it to pick the
   * layout a tap opens). The choice changes only when the save succeeds.
   */
  async setAlerts(layout: AlertsLayout | null): Promise<void> {
    await this.patchStored((record) => {
      const { alerts: _previous, ...rest } = record;
      return layout === null ? rest : { ...rest, alerts: layout };
    });
  }

  /**
   * A `device.updated` event for this device (carries `current: false`): the signed-in device
   * takes its new fields, e.g. `push`. Other devices' updates are ignored.
   */
  applyDeviceUpdate(device: Device): void {
    const state = this.state;
    if (state.status !== "ready" || state.device.deviceId !== device.deviceId) return;
    this.setState({ status: "ready", device: { ...device, current: true } });
  }

  /** The core's view of this device's push subscription; null until signed in. */
  corePush(): "on" | "off" | null {
    const state = this.state;
    return state.status === "ready" ? (state.device.push ?? "off") : null;
  }

  /** Records what the core just confirmed (`push.subscribe` or `push.unsubscribe` accepted). */
  markPush(push: "on" | "off"): void {
    const state = this.state;
    if (state.status !== "ready" || state.device.push === push) return;
    this.setState({ status: "ready", device: { ...state.device, push } });
  }

  /** Forget the token (the core refused it); the next `getToken` signs in again. */
  invalidateToken(): void {
    this.token = null;
  }

  /**
   * Runs an API call with a token. On 401 `token_expired` or `unauthenticated` (e.g. after a
   * core restart) it signs in once and retries once; on `device_unknown` it forgets the device.
   */
  async authed<T>(call: (token: string) => Promise<T>): Promise<T> {
    try {
      return await call(await this.getToken());
    } catch (error) {
      if (isAuthFailure(error)) {
        this.invalidateToken();
        return call(await this.signIn());
      }
      if (error instanceof ApiError && error.code === ErrorCodes.deviceUnknown) {
        await this.forget();
      }
      throw error;
    }
  }

  /** The device was revoked or is unknown: wipe the record and show the pairing screen. */
  async forget(): Promise<void> {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = null;
    this.token = null;
    this.record = null;
    try {
      await this.deps.store.clear();
    } finally {
      this.setState({ status: "unpaired" });
    }
  }
}

export const session = new Session({
  store: indexedDbDeviceStore,
  api: { pairDevice, requestChallenge, requestToken },
  subtle: globalThis.crypto?.subtle,
  now: () => Date.now(),
});
