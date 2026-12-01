import { webcrypto } from "node:crypto";
import { authChallengeMessage } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import {
  fromBase64url,
  importPublicKey,
  jwkThumbprint,
  KeyInvalidError,
  validatePublicKey,
  verifySignature,
} from "./keys.ts";

const { subtle } = webcrypto;

async function newKeyPair() {
  const pair = (await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
    "sign",
    "verify",
  ])) as webcrypto.CryptoKeyPair;
  const jwk = await subtle.exportKey("jwk", pair.publicKey);
  return { pair, jwk };
}

async function sign(privateKey: webcrypto.CryptoKey, message: string): Promise<string> {
  const signature = await subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    privateKey,
    new TextEncoder().encode(message),
  );
  return Buffer.from(signature).toString("base64url");
}

describe("JWK thumbprint (RFC 7638)", () => {
  it("matches the RFC 7638 section 3.1 example", () => {
    // The RFC's RSA example: the canonical form is the same rule for every key type.
    const n =
      "0vx7agoebGcQSuuPiLJXZptN9nndrQmbXEps2aiAFbWhM78LhWx4cbbfAAtVT86zwu1RK7aPFFxuhDR1L6tSoc_BJECPebWKRXjBZCiFV4n3oknjhMstn64tZ_2W-5JsGY4Hc5n9yBXArwl93lqt7_RN5w6Cf0h4QyQ5v-65YGjQR0_FDW2QvzqY368QQMicAtaSqzs8KJZgnYb9c7d0zgdAZHzu6qMQvRL5hajrn1n91CbOpbISD08qNLyrdkt-bFTWhAI4vMQFh6WeZu0fM4lFd2NcRwr3XPksINHaQ-G_xBniIqbw0Ls1jF44-csFCur-kEgU8awapJzKnqDKgw";
    expect(jwkThumbprint({ e: "AQAB", kty: "RSA", n })).toBe(
      "NzbLsXh8uDCcd-6MNwXF4W_7noWXFZAfHkxZsRGC9Xs",
    );
  });

  it("uses only crv, kty, x and y of an EC key, in that order", async () => {
    const { jwk } = await newKeyPair();
    const validated = await validatePublicKey({ ...jwk, ext: true, key_ops: ["verify"] });
    const canonical = `{"crv":"P-256","kty":"EC","x":"${jwk.x}","y":"${jwk.y}"}`;
    const expected = Buffer.from(
      await subtle.digest("SHA-256", new TextEncoder().encode(canonical)),
    ).toString("base64url");
    expect(validated.thumbprint).toBe(expected);
    expect(validated.jwk).toEqual({ kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y });
  });
});

describe("public key validation", () => {
  it("refuses anything that is not an EC P-256 public JWK", async () => {
    const { jwk } = await newKeyPair();
    const rsa = await subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["sign", "verify"],
    );
    const p384 = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-384" }, true, [
      "sign",
      "verify",
    ]);
    const extractable = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
      "sign",
      "verify",
    ]);
    const privateJwk = await subtle.exportKey("jwk", extractable.privateKey);
    const bad: unknown[] = [
      null,
      "key",
      {},
      await subtle.exportKey("jwk", rsa.publicKey),
      await subtle.exportKey("jwk", p384.publicKey),
      privateJwk, // carries `d`
      { ...jwk, x: "short" },
      { ...jwk, y: `${jwk.y}A` },
      { ...jwk, x: "*".repeat(43) },
      // Valid encodings of a point that is not on the curve.
      { ...jwk, y: Buffer.alloc(32, 7).toString("base64url") },
    ];
    for (const key of bad) {
      await expect(validatePublicKey(key), JSON.stringify(key)).rejects.toBeInstanceOf(
        KeyInvalidError,
      );
    }
  });
});

describe("signature verification (P1363, base64url)", () => {
  it("accepts the device's signature over the exact challenge string only", async () => {
    const { pair, jwk } = await newKeyPair();
    const key = await importPublicKey({ kty: "EC", crv: "P-256", x: jwk.x ?? "", y: jwk.y ?? "" });
    const message = authChallengeMessage("dev_01J9Z3K5V7X8Y9Z0A1B2C3D4E5", "nonce");
    expect(message).toBe("agent-hub/v1/auth\ndev_01J9Z3K5V7X8Y9Z0A1B2C3D4E5\nnonce");
    const signature = await sign(pair.privateKey, message);
    expect(fromBase64url(signature)).toHaveLength(64);

    expect(await verifySignature(key, message, signature)).toBe(true);
    expect(await verifySignature(key, `${message}x`, signature)).toBe(false);

    const other = await newKeyPair();
    expect(await verifySignature(key, message, await sign(other.pair.privateKey, message))).toBe(
      false,
    );
    // Not 64 bytes, not base64url, empty.
    expect(await verifySignature(key, message, signature.slice(0, 40))).toBe(false);
    expect(await verifySignature(key, message, `${signature}AAAA`)).toBe(false);
    expect(await verifySignature(key, message, `${signature.slice(0, -1)}+`)).toBe(false);
    expect(await verifySignature(key, message, "")).toBe(false);
  });
});
