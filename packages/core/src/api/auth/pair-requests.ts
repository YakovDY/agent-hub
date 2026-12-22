/**
 * The open pair requests of other hubs (FB-99), in memory only: a restart forgets them. See
 * `packages/contract/src/v1/pair-requests.ts` for the exchange.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  type DeviceRight,
  type PairRequestState,
  type PendingPairRequest,
  pairRequestCode,
  pairRequestCommit,
  toTime,
} from "@agent-hub/contract";
import { ulid } from "ulid";
import type { ValidatedKey } from "./keys.ts";

export const PAIR_REQUEST_TTL_MS = 5 * 60_000;
/** A requester reveals at once; one that does not frees its place after this. */
export const PAIR_REVEAL_WINDOW_MS = 30_000;
export const PAIR_REQUESTS_OPEN_MAX = 3;
/** An answered request stays readable at least this long, a finished one is dropped after. */
const ANSWERED_KEEP_MS = 60_000;

export interface PairRequestEntry {
  requestId: string;
  name: string;
  key: ValidatedKey;
  /** Where the request came from (the device's `origin` when accepted). */
  origin: "local" | "remote";
  /** The computer that asked, through the tunnel; null: not known. */
  source: string | null;
  commit: string;
  /** FB-104: asked together with the pairing; the dialog names them. */
  rights: readonly DeviceRight[];
  nonce: string;
  createdAt: number;
  expiresAt: number;
  /** Set by the reveal; nothing is shown to anybody before it. */
  code: string | null;
  answer: { state: "accepted"; deviceId: string } | { state: "declined" } | null;
  answeredAt: number | null;
  /** Replaced by a newer request with the same key or of the same computer. */
  replaced: boolean;
}

export type PairProofError = "not_found" | "mismatch";

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

export class PairRequests {
  private readonly entries = new Map<string, PairRequestEntry>();
  private readonly now: () => number;

  constructor(options: { now: () => number }) {
    this.now = options.now;
  }

  stateOf(entry: PairRequestEntry): PairRequestState {
    if (entry.answer) return entry.answer.state;
    const now = this.now();
    if (entry.replaced || now >= entry.expiresAt) return "expired";
    if (entry.code === null && now >= entry.createdAt + PAIR_REVEAL_WINDOW_MS) return "expired";
    return "pending";
  }

  private prune(): void {
    const now = this.now();
    for (const [id, entry] of this.entries) {
      const until = Math.max(entry.expiresAt, (entry.answeredAt ?? 0) + ANSWERED_KEEP_MS);
      if (now >= until + ANSWERED_KEEP_MS) this.entries.delete(id);
    }
  }

  /**
   * Null when too many are open. A request of the same key or the same computer replaces the
   * older one, so one computer never holds more than one place.
   */
  create(input: {
    name: string;
    key: ValidatedKey;
    origin: "local" | "remote";
    source: string | null;
    commit: string;
    rights?: readonly DeviceRight[];
  }): PairRequestEntry | null {
    this.prune();
    const open = [...this.entries.values()].filter((entry) => this.stateOf(entry) === "pending");
    const same = open.filter(
      (entry) =>
        entry.key.thumbprint === input.key.thumbprint ||
        (input.source !== null && entry.source === input.source),
    );
    if (open.length - same.length >= PAIR_REQUESTS_OPEN_MAX) return null;
    for (const entry of same) entry.replaced = true;
    const createdAt = this.now();
    const entry: PairRequestEntry = {
      ...input,
      rights: [...new Set(input.rights ?? [])],
      requestId: `pr_${ulid()}`,
      nonce: randomBytes(32).toString("base64url"),
      createdAt,
      expiresAt: createdAt + PAIR_REQUEST_TTL_MS,
      code: null,
      answer: null,
      answeredAt: null,
      replaced: false,
    };
    this.entries.set(entry.requestId, entry);
    return entry;
  }

  /** The request, for the one who holds the `clientNonce` behind its commit. */
  async prove(requestId: string, clientNonce: string): Promise<PairRequestEntry | PairProofError> {
    this.prune();
    const entry = this.entries.get(requestId);
    if (!entry) return "not_found";
    return sameText(await pairRequestCommit(clientNonce), entry.commit) ? entry : "mismatch";
  }

  /**
   * Computes the code from a proven `clientNonce`; true when this made the request show. A
   * repeat, or a request that is over, changes nothing.
   */
  async reveal(entry: PairRequestEntry, clientNonce: string): Promise<boolean> {
    if (entry.code !== null || this.stateOf(entry) !== "pending") return false;
    const code = await pairRequestCode(entry.key.jwk, clientNonce, entry.nonce);
    // Computed across an await: the request may have ended or been revealed meanwhile.
    if (entry.code !== null || this.stateOf(entry) !== "pending") return false;
    entry.code = code;
    return true;
  }

  /** A revealed request still waiting for its answer, or null. */
  waiting(requestId: string): PairRequestEntry | null {
    const entry = this.entries.get(requestId);
    return entry && entry.code !== null && this.stateOf(entry) === "pending" ? entry : null;
  }

  answer(entry: PairRequestEntry, answer: NonNullable<PairRequestEntry["answer"]>): void {
    entry.answer = answer;
    entry.answeredAt = this.now();
  }

  /** What a person's device shows, oldest first. */
  list(): PendingPairRequest[] {
    this.prune();
    return [...this.entries.values()].flatMap((entry) =>
      entry.code !== null && this.stateOf(entry) === "pending"
        ? [
            {
              requestId: entry.requestId,
              name: entry.name,
              code: entry.code,
              ...(entry.rights.length > 0 ? { rights: [...entry.rights] } : {}),
              createdAt: toTime(entry.createdAt),
              expiresAt: toTime(entry.expiresAt),
            },
          ]
        : [],
    );
  }
}
