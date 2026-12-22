import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { pairRequestCode, pairRequestCommit } from "./pair-requests.ts";

const KEY = { kty: "EC", crv: "P-256", x: "x".repeat(43), y: "y".repeat(43) } as const;
const A = "a".repeat(43);
const B = "b".repeat(43);

describe("pairRequestCommit", () => {
  it("is the base64url SHA-256 of the client nonce", async () => {
    expect(await pairRequestCommit(A)).toBe(createHash("sha256").update(A).digest("base64url"));
  });
});

describe("pairRequestCode", () => {
  it("is six digits and the same for the same inputs, whatever else the key object holds", async () => {
    const code = await pairRequestCode(KEY, A, B);
    expect(code).toMatch(/^[0-9]{6}$/);
    const extra = { ext: true, y: KEY.y, x: KEY.x, crv: KEY.crv, kty: KEY.kty };
    expect(await pairRequestCode(extra, A, B)).toBe(code);
  });

  it("follows the key and both nonces", async () => {
    const codes = new Set([
      await pairRequestCode(KEY, A, B),
      await pairRequestCode({ ...KEY, x: "z".repeat(43) }, A, B),
      await pairRequestCode(KEY, B, B),
      await pairRequestCode(KEY, A, A),
    ]);
    expect(codes.size).toBe(4);
  });
});
