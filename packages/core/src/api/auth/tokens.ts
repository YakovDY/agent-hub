import { createHash, randomBytes } from "node:crypto";
import { ErrorCodes } from "@agent-hub/contract";

export const NONCE_TTL_MS = 60_000;
export const TOKEN_TTL_MS = 12 * 60 * 60_000;
/** Expired tokens are kept this long so `token_expired` can be told from `unauthenticated`. */
export const TOKEN_REMEMBER_MS = 12 * 60 * 60_000;

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("base64url");
}

function random32(): string {
  return randomBytes(32).toString("base64url");
}

interface NonceEntry {
  deviceId: string;
  expiresAt: number;
}

/** Single-use challenge nonces (32 random bytes, 60 s), in memory only. */
export class NonceStore {
  private readonly entries = new Map<string, NonceEntry>();
  private readonly now: () => number;
  private readonly ttlMs: number;

  constructor(options: { now: () => number; ttlMs?: number }) {
    this.now = options.now;
    this.ttlMs = options.ttlMs ?? NONCE_TTL_MS;
  }

  issue(deviceId: string): { nonce: string; expiresAt: number } {
    this.prune();
    const nonce = random32();
    const expiresAt = this.now() + this.ttlMs;
    this.entries.set(nonce, { deviceId, expiresAt });
    return { nonce, expiresAt };
  }

  /**
   * Removes the nonce whatever the outcome (consumed on any attempt) and reports whether it
   * was outstanding, unexpired and issued to `deviceId`.
   */
  consume(nonce: string, deviceId: string): boolean {
    const entry = this.entries.get(nonce);
    this.entries.delete(nonce);
    return entry !== undefined && entry.deviceId === deviceId && this.now() < entry.expiresAt;
  }

  dropDevice(deviceId: string): void {
    for (const [nonce, entry] of this.entries) {
      if (entry.deviceId === deviceId) this.entries.delete(nonce);
    }
  }

  size(): number {
    return this.entries.size;
  }

  private prune(): void {
    const now = this.now();
    for (const [nonce, entry] of this.entries) {
      if (now >= entry.expiresAt) this.entries.delete(nonce);
    }
  }
}

interface TokenEntry {
  deviceId: string;
  expiresAt: number;
}

export type TokenCheck =
  | { ok: true; deviceId: string; expiresAt: number }
  | { ok: false; error: typeof ErrorCodes.unauthenticated | typeof ErrorCodes.tokenExpired };

/**
 * Bearer tokens (32 random bytes, 12 h). Only the SHA-256 of a token is kept, in memory: a
 * core restart invalidates every token.
 */
export class TokenStore {
  private readonly entries = new Map<string, TokenEntry>();
  private readonly now: () => number;
  private readonly ttlMs: number;

  constructor(options: { now: () => number; ttlMs?: number }) {
    this.now = options.now;
    this.ttlMs = options.ttlMs ?? TOKEN_TTL_MS;
  }

  issue(deviceId: string): { token: string; expiresAt: number } {
    this.prune();
    const token = random32();
    const expiresAt = this.now() + this.ttlMs;
    this.entries.set(sha256(token), { deviceId, expiresAt });
    return { token, expiresAt };
  }

  check(token: string): TokenCheck {
    const entry = this.entries.get(sha256(token));
    if (entry === undefined) return { ok: false, error: ErrorCodes.unauthenticated };
    if (this.now() >= entry.expiresAt) return { ok: false, error: ErrorCodes.tokenExpired };
    return { ok: true, deviceId: entry.deviceId, expiresAt: entry.expiresAt };
  }

  dropDevice(deviceId: string): void {
    for (const [hash, entry] of this.entries) {
      if (entry.deviceId === deviceId) this.entries.delete(hash);
    }
  }

  size(): number {
    return this.entries.size;
  }

  private prune(): void {
    const now = this.now();
    for (const [hash, entry] of this.entries) {
      if (now >= entry.expiresAt + TOKEN_REMEMBER_MS) this.entries.delete(hash);
    }
  }
}
