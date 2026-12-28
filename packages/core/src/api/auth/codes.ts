import { randomBytes } from "node:crypto";
import { ErrorCodes, type PairingTarget } from "@agent-hub/contract";

/** Crockford base32 alphabet (no I, L, O, U). 32 symbols: one byte & 31 has no bias. */
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE = /^[0-9A-HJKMNP-TV-Z]{8}$/;

export const PAIRING_CODE_TTL_MS = 5 * 60_000;
export const PAIRING_MAX_WRONG_TRIES = 5;
/** Expired, used and locked codes are remembered this long so the answer can name them. */
export const PAIRING_REMEMBER_MS = 60 * 60_000;

type CodeState = "open" | "used" | "locked";

interface CodeEntry {
  expiresAt: number;
  state: CodeState;
  /** Where the code may be redeemed (AD-72). */
  target: PairingTarget;
  /** The device that asked for it; null: this computer's command line. */
  madeBy: string | null;
  /** FB-116: asked for by a linked hub; it pairs a person's device only. */
  viaHub: ViaHub | null;
}

/** The linked hub a code was asked through. */
export interface ViaHub {
  id: string;
  name: string;
}

/** A code a linked hub asked for: its user presses once, at once. */
export const VIA_HUB_CODE_TTL_MS = 2 * 60_000;

export interface IssuedCode {
  /** Display form `XXXX-XXXX`. */
  code: string;
  expiresAt: number;
}

export type CodeCheck =
  | { ok: true; code: string; viaHub?: ViaHub }
  | {
      ok: false;
      error:
        | typeof ErrorCodes.pairingCodeInvalid
        | typeof ErrorCodes.pairingCodeExpired
        | typeof ErrorCodes.pairingLocked;
    };

/** `k7qm2xrt`, `K7QM-2XRT`, `k7qm 2xrt` → `K7QM2XRT`; Crockford I/L → 1, O → 0. */
export function normalizeCode(input: string): string {
  return input.toUpperCase().replace(/[\s-]/g, "").replace(/[IL]/g, "1").replace(/O/g, "0");
}

export function displayCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/**
 * One-time pairing codes (AD-30), in memory only. Every wrong try since the last code was
 * created counts; the 5th locks every outstanding code.
 */
export class PairingCodes {
  private readonly entries = new Map<string, CodeEntry>();
  private wrongTries = 0;
  private readonly now: () => number;
  private readonly ttlMs: number;

  constructor(options: { now: () => number; ttlMs?: number }) {
    this.now = options.now;
    this.ttlMs = options.ttlMs ?? PAIRING_CODE_TTL_MS;
  }

  create(
    target: PairingTarget = "local",
    madeBy: string | null = null,
    viaHub: ViaHub | null = null,
  ): IssuedCode {
    this.prune();
    let code: string;
    do {
      code = Array.from(randomBytes(8), (byte) => ALPHABET[byte & 31]).join("");
    } while (this.entries.has(code));
    const expiresAt =
      this.now() + (viaHub ? Math.min(this.ttlMs, VIA_HUB_CODE_TTL_MS) : this.ttlMs);
    this.entries.set(code, { expiresAt, state: "open", target, madeBy, viaHub });
    // Only the user's own code starts the count of wrong tries anew.
    if (!viaHub) this.wrongTries = 0;
    return { code: displayCode(code), expiresAt };
  }

  /**
   * Checks a code without consuming it; a failure counts as a wrong try. A code redeemed on
   * the wrong origin kind (a `remote` code on localhost, a `local` code through the tunnel)
   * looks exactly like an unknown code (AD-72).
   */
  check(input: string, originKind: PairingTarget): CodeCheck {
    this.prune();
    const code = normalizeCode(input);
    const found = CODE.test(code) ? this.entries.get(code) : undefined;
    // A code for the other origin kind is indistinguishable from an unknown one.
    const entry = found?.target === originKind ? found : undefined;
    if (entry?.state === "locked") return { ok: false, error: ErrorCodes.pairingLocked };
    let error: CodeCheck & { ok: false };
    if (entry === undefined || entry.state === "used") {
      error = { ok: false, error: ErrorCodes.pairingCodeInvalid };
    } else if (this.now() >= entry.expiresAt) {
      error = { ok: false, error: ErrorCodes.pairingCodeExpired };
    } else {
      return { ok: true, code, ...(entry.viaHub ? { viaHub: entry.viaHub } : {}) };
    }
    this.wrongTry();
    return error;
  }

  /** Burns a code that `check` accepted. */
  consume(code: string): void {
    const entry = this.entries.get(code);
    if (entry) entry.state = "used";
  }

  /** A revoked device leaves no code behind (AD-76). */
  dropDevice(deviceId: string): void {
    for (const entry of this.entries.values()) {
      if (entry.madeBy === deviceId && entry.state === "open") entry.state = "used";
    }
  }

  /** Outstanding (open, unexpired) codes; for tests and status. */
  openCount(): number {
    const now = this.now();
    let count = 0;
    for (const entry of this.entries.values()) {
      if (entry.state === "open" && now < entry.expiresAt) count += 1;
    }
    return count;
  }

  private wrongTry(): void {
    this.wrongTries += 1;
    if (this.wrongTries < PAIRING_MAX_WRONG_TRIES) return;
    const now = this.now();
    for (const entry of this.entries.values()) {
      if (entry.state === "open" && now < entry.expiresAt) entry.state = "locked";
    }
  }

  private prune(): void {
    const now = this.now();
    for (const [code, entry] of this.entries) {
      if (now >= entry.expiresAt + PAIRING_REMEMBER_MS) this.entries.delete(code);
    }
  }
}
