/**
 * FB-99: pairing of another hub with a matching code. The other hub's core (the requester) asks,
 * a person's device on this one confirms; no code is typed and no link carried.
 *
 * 1. `POST /api/v1/pair/requests` with the key and `commit = pairRequestCommit(clientNonce)`.
 * 2. `POST /api/v1/pair/requests/{requestId}/reveal` with `clientNonce`.
 * 3. Both sides show `pairRequestCode(publicKey, clientNonce, nonce)`; the code is never sent by
 *    this exchange. The requester polls `POST /api/v1/pair/requests/{requestId}/status`.
 * 4. A person's device reads `GET /api/v1/pair/requests` (and `pairRequests.changed`) and sends
 *    `devices.answerPairRequest`.
 *
 * The order commit, nonce, reveal stops a computer in the middle from choosing values that give
 * both sides the same code.
 */
import { z } from "zod";
import { DeviceId, Time } from "./common.ts";
import { Device, DeviceName, PublicKeyJwk } from "./devices.ts";

/** 32 bytes, base64url without padding (a nonce, a client nonce, a commit). */
const Bytes32 = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

/** `pr_` + ULID. */
export const PairRequestId = z.string().regex(/^pr_[0-9A-HJKMNP-TV-Z]{26}$/);
export type PairRequestId = z.infer<typeof PairRequestId>;

/** `POST /api/v1/pair/requests` (no token). `commit`: see `pairRequestCommit`. */
export const PairRequestCreate = z.object({
  name: DeviceName,
  publicKey: PublicKeyJwk,
  role: z.literal("core"),
  commit: Bytes32,
});
export type PairRequestCreate = z.infer<typeof PairRequestCreate>;

export const PairRequestCreated = z.object({
  requestId: PairRequestId,
  nonce: Bytes32,
  expiresAt: Time,
});
export type PairRequestCreated = z.infer<typeof PairRequestCreated>;

export const PairRequestState = z.enum(["pending", "accepted", "declined", "expired"]);
export type PairRequestState = z.infer<typeof PairRequestState>;

/** The body of `reveal` and of `status`. */
export const PairRequestProof = z.object({ clientNonce: Bytes32 });
export type PairRequestProof = z.infer<typeof PairRequestProof>;

export const PairRequestRevealed = z.object({ status: PairRequestState });
export type PairRequestRevealed = z.infer<typeof PairRequestRevealed>;

/** `device` is present when `status` is `accepted`: sign in with its `deviceId`. */
export const PairRequestStatus = z.object({
  status: PairRequestState,
  device: Device.optional(),
});
export type PairRequestStatus = z.infer<typeof PairRequestStatus>;

/** A revealed request waiting for the user, as a person's device sees it. */
export const PendingPairRequest = z.object({
  requestId: PairRequestId,
  /** The name the other hub gives itself: untrusted text. */
  name: DeviceName,
  /** Six digits, to compare with the other hub's screen. */
  code: z.string().regex(/^[0-9]{6}$/),
  createdAt: Time,
  expiresAt: Time,
});
export type PendingPairRequest = z.infer<typeof PendingPairRequest>;

/** `GET /api/v1/pair/requests` (person) and the data of `pairRequests.changed`. */
export const PairRequestList = z.object({ items: z.array(PendingPairRequest) });
export type PairRequestList = z.infer<typeof PairRequestList>;

/** Exported for tests and clients that show the device after accepting. */
export const PairRequestAnswerResult = z.object({ deviceId: DeviceId.nullable() });
export type PairRequestAnswerResult = z.infer<typeof PairRequestAnswerResult>;

const text = new TextEncoder();

async function sha256(value: string): Promise<Uint8Array> {
  return new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", text.encode(value)));
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

/** SHA-256 over the UTF-8 bytes of the `clientNonce` string, base64url. */
export async function pairRequestCommit(clientNonce: string): Promise<string> {
  return base64url(await sha256(clientNonce));
}

/**
 * The six digits both hubs show: from the requester's RFC 7638 key thumbprint, `clientNonce` and
 * the answering hub's `nonce`.
 */
export async function pairRequestCode(
  publicKey: PublicKeyJwk,
  clientNonce: string,
  nonce: string,
): Promise<string> {
  const { crv, kty, x, y } = publicKey;
  const thumbprint = base64url(await sha256(JSON.stringify({ crv, kty, x, y })));
  const digest = await sha256(`agent-hub/v1/pair-request\n${thumbprint}\n${clientNonce}\n${nonce}`);
  const number = new DataView(digest.buffer).getUint32(0) % 1_000_000;
  return String(number).padStart(6, "0");
}
