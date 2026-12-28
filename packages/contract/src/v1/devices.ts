import { z } from "zod";
import { DeviceId, Time } from "./common.ts";
import { DeviceKind, DeviceOrigin, DevicePush, FormFactor } from "./remote.ts";

/** A device's public key as exported by WebCrypto (EC P-256). Extra JWK members are ignored. */
export const PublicKeyJwk = z.object({
  kty: z.literal("EC"),
  crv: z.literal("P-256"),
  x: z.string(),
  y: z.string(),
});
export type PublicKeyJwk = z.infer<typeof PublicKeyJwk>;

/**
 * FB-83 (AD-121): what a device may do. `person` is a browser or app of the user. `core` is
 * another hub that shows this one's agents: an allowlist of reads and agent commands only.
 */
export const DeviceRole = z.enum(["person", "core"]);
export type DeviceRole = z.infer<typeof DeviceRole>;

/**
 * FB-104: a right beyond the role, granted by this computer's user. `projects`: list this
 * computer's folders and register projects. `gateway` (FB-116): ask which computers this one is
 * linked to and reach them through it. Send it only to a core with `CORE_GATEWAY_FEATURE`.
 */
export const DeviceRight = z.enum(["projects", "gateway"]);
export type DeviceRight = z.infer<typeof DeviceRight>;

/** The rights a request names. */
export const DeviceRights = z.array(DeviceRight).max(8);

/**
 * A paired device. `current` is true only in HTTP responses, for the calling device; it is
 * always false inside events (broadcast).
 */
export const Device = z.object({
  deviceId: DeviceId,
  name: z.string(),
  createdAt: Time,
  lastSeenAt: Time.nullable(),
  current: z.boolean(),
  /** E06: where the device paired (`remote` = through the tunnel). */
  origin: DeviceOrigin.optional(),
  /** E06: declared by the client at pairing. */
  formFactor: FormFactor.optional(),
  /** E06: `desk` (local), `remote` (remote desktop) or `phone`. */
  kind: DeviceKind.optional(),
  /** E06: `on` while the core holds a push subscription for this device (AD-75). */
  push: DevicePush.optional(),
  /** FB-83: absent means `person` (an older core). */
  role: DeviceRole.optional(),
  /** FB-104: granted rights (`DeviceRight`; open); absent or empty: none. */
  rights: z.array(z.string()).optional(),
});
export type Device = z.infer<typeof Device>;

/** A one-time pairing code (8 Crockford base32 chars shown as `K7QM-2XRT`), valid 5 min. */
export const PairingCode = z.object({
  code: z.string(),
  expiresAt: Time,
  /** `http://localhost:<apiPort>/pair#code=K7QM-2XRT`, the QR payload. */
  url: z.string(),
});
export type PairingCode = z.infer<typeof PairingCode>;

/** Device name: 1 to 64 characters. */
export const DeviceName = z.string().min(1).max(64);

/** `POST /api/v1/pair`. The code is accepted with or without the dash, in any case. */
export const PairRequest = z.object({
  code: z.string(),
  name: DeviceName,
  publicKey: PublicKeyJwk,
  /** E06: the client's form factor (default `desktop`). */
  formFactor: FormFactor.optional(),
  /** FB-83: default `person`. A client declares it itself: `core` only takes rights away. */
  role: DeviceRole.optional(),
});
export type PairRequest = z.infer<typeof PairRequest>;

export const PairResponse = z.object({
  device: Device,
});
export type PairResponse = z.infer<typeof PairResponse>;

/** `POST /api/v1/auth/challenge`. */
export const AuthChallengeRequest = z.object({
  deviceId: DeviceId,
});
export type AuthChallengeRequest = z.infer<typeof AuthChallengeRequest>;

/** A single-use nonce (32 random bytes, base64url), valid 60 s. */
export const AuthChallengeResponse = z.object({
  nonce: z.string(),
  expiresAt: Time,
});
export type AuthChallengeResponse = z.infer<typeof AuthChallengeResponse>;

/**
 * `POST /api/v1/auth/token`. `signature` is ECDSA P-256 / SHA-256 over the UTF-8 bytes of
 * `authChallengeMessage(deviceId, nonce)`, IEEE P1363 (r||s, 64 bytes), base64url.
 */
export const AuthTokenRequest = z.object({
  deviceId: z.string(),
  nonce: z.string(),
  signature: z.string(),
});
export type AuthTokenRequest = z.infer<typeof AuthTokenRequest>;

/** Bearer token, valid 12 h, held in core memory only (a core restart invalidates it). */
export const AuthTokenResponse = z.object({
  token: z.string(),
  expiresAt: Time,
  device: Device,
});
export type AuthTokenResponse = z.infer<typeof AuthTokenResponse>;

/** `GET /api/v1/devices`. */
export const DevicesList = z.object({
  items: z.array(Device),
});
export type DevicesList = z.infer<typeof DevicesList>;

/** The exact string a device signs to get a token (AD-30). */
export function authChallengeMessage(deviceId: string, nonce: string): string {
  return `agent-hub/v1/auth\n${deviceId}\n${nonce}`;
}
