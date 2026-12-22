import {
  authChallengeMessage,
  type Device,
  ErrorCodes,
  type FormFactor,
} from "@agent-hub/contract";
import type { DeviceAuthApi } from "./auth-api.ts";
import { ApiError, lostAnswer, NetworkError } from "./client.ts";
import type { DeviceRecord, DeviceStore } from "./device-store.ts";
import { callAll } from "./listeners.ts";

/** Where this client stands as a paired device. */
export type AuthState =
  | { status: "loading" }
  | { status: "unpaired" }
  | { status: "signing-in"; deviceName: string }
  | { status: "ready"; device: Device }
  | { status: "offline"; deviceName: string }
  /** Sign-in or the key store failed for another reason (e.g. `rate_limited`); retryable. */
  | { status: "failed"; deviceName: string | null; code: string };

/** The token is renewed this long after it was issued (it is valid 12 h). */
export const TOKEN_REFRESH_MS = 11 * 60 * 60_000;
/** A renewal that failed (the computer just woke, the network is not back) is tried again. */
export const TOKEN_REFRESH_RETRY_MS = 60_000;

export interface DeviceSessionDeps<R extends DeviceRecord = DeviceRecord> {
  store: DeviceStore<R>;
  api: DeviceAuthApi;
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
  /** As the other errors of the library, so that words can be chosen by `code`. */
  readonly code = "not_paired";
  constructor() {
    super("This browser is not paired.");
    this.name = "NotPairedError";
  }
}

/**
 * This browser as a paired device: its key in IndexedDB, its bearer token in memory only.
 * All checks happen in the core; this only signs challenges and keeps the token fresh.
 */
export class DeviceSession<R extends DeviceRecord = DeviceRecord> {
  private state: AuthState = { status: "loading" };
  /** The stored record as last read or written by this window. */
  protected record: R | null = null;
  private token: { value: string; expiresAt: number } | null = null;
  private signingIn: Promise<string> | null = null;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  /** Raised by `stop`: a sign-in that ends after it keeps no token and starts no timer. */
  private generation = 0;
  /** Counts pairings: a `start` that read the store before one must not undo it. */
  private pairings = 0;
  private readonly listeners = new Set<() => void>();
  protected readonly deps: DeviceSessionDeps<R>;

  constructor(deps: DeviceSessionDeps<R>) {
    this.deps = deps;
  }

  /** The same object until something changes. */
  getState = (): AuthState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private setState(state: AuthState): void {
    this.state = state;
    callAll(this.listeners);
  }

  /**
   * Loads the stored device and signs in; with no record the state is `unpaired`. Never
   * rejects: every failure ends in a state the app renders (with a Retry where it helps).
   */
  async start(): Promise<void> {
    const { pairings } = this;
    try {
      const stored = await this.deps.store.load();
      if (pairings !== this.pairings) return;
      this.record = stored;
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
    const record = {
      deviceId: device.deviceId,
      keyPair,
      name: device.name,
      pairedAt: device.createdAt,
    } as R;
    await this.deps.store.save(record);
    this.pairings += 1;
    this.record = record;
    // A sign-in under way is the one of the device before.
    await this.signingIn?.catch(() => {});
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
    const generation = this.generation;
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
      // Forgotten or paired again meanwhile: this answer is of a device that is gone.
      if (this.record?.deviceId !== record.deviceId) return issued.token;
      if (generation === this.generation) {
        this.token = { value: issued.token, expiresAt: Date.parse(issued.expiresAt) };
        this.scheduleRefresh();
      }
      this.setState({ status: "ready", device: issued.device });
      return issued.token;
    } catch (error) {
      if (error instanceof ApiError && error.code === ErrorCodes.deviceUnknown) {
        if (await this.dropDevice(record.deviceId)) return this.doSignIn();
      } else if (error instanceof NetworkError) {
        // A failed renewal takes nothing away while the token still serves.
        if (this.state.status !== "ready" || !this.tokenServes()) {
          this.setState({ status: "offline", deviceName: record.name });
        }
      } else if (this.state.status !== "ready") {
        const code = error instanceof ApiError ? error.code : "unknown";
        this.setState({ status: "failed", deviceName: record.name, code });
      }
      throw error;
    }
  }

  private scheduleRefresh(delay = TOKEN_REFRESH_MS): void {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      const { generation } = this;
      this.signIn().catch(() => {
        const wanted = generation === this.generation && this.record !== null;
        if (wanted && !this.refreshTimer) this.scheduleRefresh(TOKEN_REFRESH_RETRY_MS);
      });
    }, delay);
  }

  private tokenServes(): boolean {
    return this.token !== null && this.deps.now() < this.token.expiresAt;
  }

  /** A token that has not reached its end, signing in when there is none. */
  async getToken(): Promise<string> {
    if (this.token && this.tokenServes()) return this.token.value;
    return this.signIn();
  }

  /** Reads the stored record, changes it and saves it: never writes back a stale copy. */
  protected async patchStored(change: (record: R) => R): Promise<void> {
    const stored = (await this.deps.store.load()) ?? this.record;
    if (!stored) throw new NotPairedError();
    const next = change(stored);
    await this.deps.store.save(next);
    this.record = next;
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

  /** Stops the token's renewal and drops the token; the key stays. `getToken` signs in again. */
  stop(): void {
    this.generation += 1;
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = null;
    this.token = null;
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
    // A failed sign-in has already said what it means for this device.
    const token = await this.getToken();
    const deviceId = this.record?.deviceId;
    try {
      return await call(token);
    } catch (error) {
      if (isAuthFailure(error)) {
        // Another call may have renewed the token since: that one is good.
        if (this.token?.value === token) this.invalidateToken();
        const lost = lostAnswer(error);
        try {
          return await call(await this.getToken());
        } catch (again) {
          // Only an answer about the command itself settles an attempt whose answer was lost.
          if (lost && !(again instanceof ApiError && again.commandId !== undefined)) throw lost;
          throw again;
        }
      }
      if (error instanceof ApiError && error.code === ErrorCodes.deviceUnknown) {
        if (await this.dropDevice(deviceId)) this.signIn().catch(() => {});
      }
      throw error;
    }
  }

  /**
   * The device was revoked or is unknown: wipe the record and show the pairing screen. When
   * another window has paired this browser again, its record is kept and used: true.
   */
  async forget(): Promise<boolean> {
    if (!(await this.dropDevice(this.record?.deviceId))) return false;
    await this.signIn().catch(() => {});
    return this.record !== null;
  }

  /** Drops the refused device; true when the store (every window's) holds another one by now. */
  private async dropDevice(refused: string | undefined): Promise<boolean> {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = null;
    this.token = null;
    const stored = await this.deps.store.load().catch(() => null);
    // Paired again in this window meanwhile.
    if (this.record && this.record.deviceId !== refused) return true;
    if (refused !== undefined && stored && stored.deviceId !== refused) {
      this.record = stored;
      return true;
    }
    this.record = null;
    try {
      await this.deps.store.clear();
    } finally {
      this.setState({ status: "unpaired" });
    }
    return false;
  }
}
