import {
  CloseCodes,
  type DeviceRight,
  type DeviceRole,
  ErrorCodes,
  EventTypes,
  type FormFactor,
  type PairingCode,
  type PairingTarget,
  toTime,
} from "@agent-hub/contract";
import type { EventBus } from "../../events/bus.ts";
import type { Logger } from "../../log.ts";
import { inTransaction } from "../../store/commands.ts";
import type { Db } from "../../store/db.ts";
import { deleteDevice, deviceRole, hasDeviceRight } from "../../store/devices.ts";
import { ApiError } from "../errors.ts";
import { PairingCodes, type ViaHub } from "./codes.ts";
import { PairRequests } from "./pair-requests.ts";
import { SourceBuckets, TokenBucket } from "./rate-limit.ts";
import { RightsRequests } from "./rights-requests.ts";
import { NonceStore, TokenStore } from "./tokens.ts";

/** An authenticated event socket, as the registry sees it. */
export interface RegisteredSocket {
  readonly deviceId: string;
  /** The host the socket came in on (`request.effectiveHost`). */
  readonly host?: string;
  close(code: number, reason: string): void;
}

/** Authenticated event sockets by device, so revocation can close them at once. */
export class SocketRegistry {
  private readonly byDevice = new Map<string, Set<RegisteredSocket>>();
  private readonly listeners = new Set<(count: number) => void>();

  /** FB-49 P8: called with the new count after every `add`, `remove` and `closeDevice`. */
  onCountChange(listener: (count: number) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    if (this.listeners.size === 0) return;
    const total = this.count();
    for (const listener of [...this.listeners]) {
      try {
        listener(total);
      } catch {
        // A listener must never break the socket registry.
      }
    }
  }

  add(socket: RegisteredSocket): void {
    let set = this.byDevice.get(socket.deviceId);
    if (!set) {
      set = new Set();
      this.byDevice.set(socket.deviceId, set);
    }
    set.add(socket);
    this.notify();
  }

  remove(socket: RegisteredSocket): void {
    const set = this.byDevice.get(socket.deviceId);
    if (!set) return;
    set.delete(socket);
    if (set.size === 0) this.byDevice.delete(socket.deviceId);
    this.notify();
  }

  closeDevice(deviceId: string, code: number, reason: string): number {
    const set = this.byDevice.get(deviceId);
    if (!set) return 0;
    this.byDevice.delete(deviceId);
    for (const socket of set) socket.close(code, reason);
    this.notify();
    return set.size;
  }

  /** Closes every socket that came in on this host (FB-99: an address that was turned off). */
  closeHost(host: string, code: number, reason: string): void {
    for (const set of [...this.byDevice.values()]) {
      for (const socket of [...set]) {
        if (socket.host !== host) continue;
        this.remove(socket);
        socket.close(code, reason);
      }
    }
  }

  closeAll(code: number, reason: string): void {
    for (const deviceId of [...this.byDevice.keys()]) this.closeDevice(deviceId, code, reason);
  }

  count(): number {
    let total = 0;
    for (const set of this.byDevice.values()) total += set.size;
    return total;
  }
}

/** A `devices.createPairingCode` result, kept in memory only for the code's life. */
export interface PairingCommand {
  name: string;
  bodyHash: string;
  code: PairingCode;
  expiresAt: number;
  /** The device that asked. */
  deviceId: string | null;
}

export interface AuthStateOptions {
  db: Db;
  bus: EventBus;
  log: Logger;
  now?: () => number;
  tokenTtlMs?: number;
  nonceTtlMs?: number;
  codeTtlMs?: number;
}

/**
 * Everything auth keeps in core memory (codes, nonces, tokens, rate buckets, sockets) plus
 * the one place that revokes a device across store, memory and sockets.
 */
export class AuthState {
  readonly now: () => number;
  readonly codes: PairingCodes;
  readonly nonces: NonceStore;
  readonly tokens: TokenStore;
  /** FB-99: pair requests of other hubs, waiting for the user. */
  readonly pairRequests: PairRequests;
  /** FB-104: rights that paired hubs asked for, in memory. */
  readonly rightsRequests: RightsRequests;
  readonly limits: {
    pair: TokenBucket;
    auth: TokenBucket;
    upload: TokenBucket;
    /** Thumbnails: a conversation with many pictures asks for all of them at once. */
    uploadRead: TokenBucket;
    /**
     * FB-99: new pair requests; reveal and the status poll share the other pair. Through the
     * tunnel each computer also has its own, so one that floods cannot shut another one out.
     */
    pairRequest: TokenBucket;
    pairRequestBySource: SourceBuckets;
    pairStatus: TokenBucket;
    pairStatusBySource: SourceBuckets;
    /** FB-116: codes a linked hub asks for, per hub. */
    hubPairing: SourceBuckets;
  };
  readonly sockets = new SocketRegistry();
  /** FB-116: what is being carried through the road; closed like sockets, never counted as one. */
  readonly relays = new SocketRegistry();
  private readonly pairingCommands = new Map<string, PairingCommand>();
  private readonly db: Db;
  private readonly bus: EventBus;
  private readonly log: Logger;

  constructor(options: AuthStateOptions) {
    const now = options.now ?? Date.now;
    this.now = now;
    this.db = options.db;
    this.bus = options.bus;
    this.log = options.log;
    this.codes = new PairingCodes({
      now,
      ...(options.codeTtlMs === undefined ? {} : { ttlMs: options.codeTtlMs }),
    });
    this.nonces = new NonceStore({
      now,
      ...(options.nonceTtlMs === undefined ? {} : { ttlMs: options.nonceTtlMs }),
    });
    this.tokens = new TokenStore({
      now,
      ...(options.tokenTtlMs === undefined ? {} : { ttlMs: options.tokenTtlMs }),
    });
    this.pairRequests = new PairRequests({ now });
    this.rightsRequests = new RightsRequests({ now });
    this.limits = {
      pair: new TokenBucket({ capacity: 10, now }),
      auth: new TokenBucket({ capacity: 30, now }),
      // FB-62: uploads per minute (a message carries at most 10 files).
      upload: new TokenBucket({ capacity: 120, now }),
      uploadRead: new TokenBucket({ capacity: 1200, now }),
      pairRequest: new TokenBucket({ capacity: 10, now }),
      // Also the bound on how many codes a computer in the middle can try (a request may be
      // dropped before its reveal once its code is known not to fit).
      pairRequestBySource: new SourceBuckets({ capacity: 5, windowMs: 5 * 60_000, now }),
      pairStatus: new TokenBucket({ capacity: 300, now }),
      pairStatusBySource: new SourceBuckets({ capacity: 60, now }),
      hubPairing: new SourceBuckets({ capacity: 5, windowMs: 5 * 60_000, now }),
    };
  }

  /** FB-83: the role of a paired device, from the store (a change applies at once). */
  roleOf(deviceId: string): DeviceRole | null {
    return deviceRole(this.db, deviceId);
  }

  /** FB-104: read from the store on every call. */
  hasRight(deviceId: string, right: DeviceRight): boolean {
    return hasDeviceRight(this.db, deviceId, right);
  }

  /**
   * A fresh one-time code bound to its target (AD-72) and its pairing URL: `localhost` for
   * `local`, `<remoteOrigin>/pair` (`/m/pair` for a phone) for `remote`. A remote code without
   * a configured `remoteOrigin` is `remote_origin_unset`.
   */
  createPairingCode(
    apiPort: number,
    options: {
      target?: PairingTarget | undefined;
      formFactor?: FormFactor | undefined;
      remoteOrigin?: string | null | undefined;
      /** The asking device, whose revocation ends the code; absent: the command line. */
      madeBy?: string | null | undefined;
      /** FB-116: a linked hub asked: a short-lived code for a person's device. */
      viaHub?: ViaHub | undefined;
    } = {},
  ): PairingCode {
    const target = options.target ?? "local";
    if (target === "remote" && !options.remoteOrigin) {
      throw new ApiError(
        400,
        ErrorCodes.remoteOriginUnset,
        "No remoteOrigin is configured; run `agent-hub remote set-origin <https-url>`.",
      );
    }
    const issued = this.codes.create(target, options.madeBy ?? null, options.viaHub ?? null);
    this.log.info("pairing_code_created", {
      expiresAt: toTime(issued.expiresAt),
      target,
      ...(options.viaHub ? { via: options.viaHub.id } : {}),
    });
    const path = options.formFactor === "phone" ? "/m/pair" : "/pair";
    return {
      code: issued.code,
      expiresAt: toTime(issued.expiresAt),
      url:
        target === "remote"
          ? `${options.remoteOrigin}${path}#code=${issued.code}`
          : `http://localhost:${apiPort}${path}#code=${issued.code}`,
    };
  }

  /** A live (unexpired) `createPairingCode` result for `commandId`. */
  getPairingCommand(commandId: string): PairingCommand | null {
    const now = this.now();
    for (const [id, entry] of this.pairingCommands) {
      if (now >= entry.expiresAt) this.pairingCommands.delete(id);
    }
    return this.pairingCommands.get(commandId) ?? null;
  }

  rememberPairingCommand(commandId: string, entry: PairingCommand): void {
    this.pairingCommands.set(commandId, entry);
  }

  /**
   * Memory and socket side of a revocation, run after the device row is deleted (and
   * committed): drop its tokens and nonces, close its sockets with 4403, broadcast.
   */
  afterDeviceDeleted(deviceId: string): void {
    this.tokens.dropDevice(deviceId);
    this.codes.dropDevice(deviceId);
    this.rightsRequests.end(deviceId);
    this.nonces.dropDevice(deviceId);
    const closed = this.sockets.closeDevice(deviceId, CloseCodes.revoked, "device revoked");
    this.relays.closeDevice(deviceId, CloseCodes.revoked, "device revoked");
    this.log.info("device_revoked", { deviceId, socketsClosed: closed });
    this.bus.publish(EventTypes.deviceRevoked, { deviceId });
  }

  /** Revokes outside a command: delete the row, then `afterDeviceDeleted`. */
  revokeDevice(deviceId: string): boolean {
    const deleted = inTransaction(this.db, () => deleteDevice(this.db, deviceId));
    if (deleted) this.afterDeviceDeleted(deviceId);
    return deleted;
  }
}

export function createAuthState(options: AuthStateOptions): AuthState {
  return new AuthState(options);
}
