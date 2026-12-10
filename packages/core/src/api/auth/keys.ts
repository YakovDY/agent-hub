import { createHash, webcrypto } from "node:crypto";
import { PublicKeyJwk } from "@agent-hub/contract";

const { subtle } = webcrypto;
const ECDSA_P256 = { name: "ECDSA", namedCurve: "P-256" } as const;
const BASE64URL = /^[A-Za-z0-9_-]*$/;

export function toBase64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

/** Strict base64url (no padding, no other alphabet); null when the text is not one. */
export function fromBase64url(text: string): Buffer | null {
  if (!BASE64URL.test(text) || text.length % 4 === 1) return null;
  return Buffer.from(text, "base64url");
}

/** The public key was not an EC P-256 JWK, or its point is not on the curve. */
export class KeyInvalidError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "KeyInvalidError";
  }
}

export interface ValidatedKey {
  /** Only the public members, as stored in `devices.public_key_jwk`. */
  jwk: PublicKeyJwk;
  key: webcrypto.CryptoKey;
  thumbprint: string;
}

/**
 * RFC 7638 JWK thumbprint: SHA-256 over the required members in lexicographic order, with
 * no whitespace, base64url. `members` must already hold only the required members.
 */
export function jwkThumbprint(members: Record<string, string>): string {
  const canonical = JSON.stringify(
    Object.fromEntries(
      Object.keys(members)
        .sort()
        .map((key) => [key, members[key]]),
    ),
  );
  return createHash("sha256").update(canonical, "utf8").digest("base64url");
}

/**
 * Validates a device public key: EC P-256 JWK, no private member, 32-byte coordinates, and a
 * point WebCrypto accepts (on the curve). Throws `KeyInvalidError`.
 */
export async function validatePublicKey(raw: unknown): Promise<ValidatedKey> {
  const parsed = PublicKeyJwk.safeParse(raw);
  if (!parsed.success) throw new KeyInvalidError("Public key must be an EC P-256 JWK.");
  if (typeof raw === "object" && raw !== null && "d" in raw) {
    throw new KeyInvalidError("Public key must not hold a private member.");
  }
  const { x, y } = parsed.data;
  const xBytes = fromBase64url(x);
  const yBytes = fromBase64url(y);
  if (xBytes?.length !== 32 || yBytes?.length !== 32) {
    throw new KeyInvalidError("Public key coordinates must be 32 bytes each.");
  }
  const jwk: PublicKeyJwk = { kty: "EC", crv: "P-256", x, y };
  let key: webcrypto.CryptoKey;
  try {
    key = await subtle.importKey("jwk", jwk, ECDSA_P256, true, ["verify"]);
  } catch {
    throw new KeyInvalidError("Public key is not a valid P-256 point.");
  }
  return { jwk, key, thumbprint: jwkThumbprint({ crv: "P-256", kty: "EC", x, y }) };
}

/** Imports a stored device key for verification. */
export function importPublicKey(jwk: PublicKeyJwk): Promise<webcrypto.CryptoKey> {
  return subtle.importKey("jwk", jwk, ECDSA_P256, false, ["verify"]);
}

/**
 * Verifies an ECDSA P-256 / SHA-256 signature in IEEE P1363 form (r||s, 64 bytes,
 * base64url) over the UTF-8 bytes of `message`. Any malformed input is simply false.
 */
export async function verifySignature(
  key: webcrypto.CryptoKey,
  message: string,
  signature: string,
): Promise<boolean> {
  const bytes = fromBase64url(signature);
  if (bytes?.length !== 64) return false;
  try {
    return await subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      new Uint8Array(bytes),
      new TextEncoder().encode(message),
    );
  } catch {
    return false;
  }
}
