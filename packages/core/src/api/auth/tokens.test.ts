import { describe, expect, it } from "vitest";
import { NONCE_TTL_MS, NonceStore, TOKEN_REMEMBER_MS, TOKEN_TTL_MS, TokenStore } from "./tokens.ts";

describe("nonces", () => {
  it("are 32 random bytes base64url, valid 60 s, single use, bound to the device", () => {
    const clock = { now: 5_000 };
    const nonces = new NonceStore({ now: () => clock.now });
    const issued = nonces.issue("dev_A");
    expect(Buffer.from(issued.nonce, "base64url")).toHaveLength(32);
    expect(issued.nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(issued.expiresAt).toBe(5_000 + NONCE_TTL_MS);

    expect(nonces.consume(issued.nonce, "dev_A")).toBe(true);
    expect(nonces.consume(issued.nonce, "dev_A")).toBe(false); // reused

    const other = nonces.issue("dev_A");
    expect(nonces.consume(other.nonce, "dev_B")).toBe(false); // other device
    expect(nonces.consume(other.nonce, "dev_A")).toBe(false); // consumed by the failed try

    const late = nonces.issue("dev_A");
    clock.now += NONCE_TTL_MS;
    expect(nonces.consume(late.nonce, "dev_A")).toBe(false); // expired
    expect(nonces.size()).toBe(0);
  });

  it("drops a device's nonces", () => {
    const nonces = new NonceStore({ now: () => 0 });
    const a = nonces.issue("dev_A");
    nonces.issue("dev_B");
    nonces.dropDevice("dev_A");
    expect(nonces.consume(a.nonce, "dev_A")).toBe(false);
    expect(nonces.size()).toBe(1);
  });
});

describe("tokens", () => {
  it("are 32 random bytes, valid 12 h, then token_expired, then forgotten (unauthenticated)", () => {
    const clock = { now: 1_000 };
    const tokens = new TokenStore({ now: () => clock.now });
    const issued = tokens.issue("dev_A");
    expect(Buffer.from(issued.token, "base64url")).toHaveLength(32);
    expect(issued.expiresAt).toBe(1_000 + TOKEN_TTL_MS);
    expect(tokens.check(issued.token)).toEqual({
      ok: true,
      deviceId: "dev_A",
      expiresAt: issued.expiresAt,
    });
    expect(tokens.check("forged")).toEqual({ ok: false, error: "unauthenticated" });

    clock.now = issued.expiresAt;
    expect(tokens.check(issued.token)).toEqual({ ok: false, error: "token_expired" });

    clock.now = issued.expiresAt + TOKEN_REMEMBER_MS;
    tokens.issue("dev_B"); // a sweep runs on issue
    expect(tokens.check(issued.token)).toEqual({ ok: false, error: "unauthenticated" });
  });

  it("keeps only hashes: the token string is not a key of the store", () => {
    const tokens = new TokenStore({ now: () => 0 });
    const { token } = tokens.issue("dev_A");
    const internal = (tokens as unknown as { entries: Map<string, unknown> }).entries;
    expect([...internal.keys()]).not.toContain(token);
    expect(JSON.stringify([...internal.entries()])).not.toContain(token);
  });

  it("drops every token of a revoked device", () => {
    const tokens = new TokenStore({ now: () => 0 });
    const a1 = tokens.issue("dev_A");
    const a2 = tokens.issue("dev_A");
    const b = tokens.issue("dev_B");
    tokens.dropDevice("dev_A");
    expect(tokens.check(a1.token).ok).toBe(false);
    expect(tokens.check(a2.token).ok).toBe(false);
    expect(tokens.check(b.token).ok).toBe(true);
  });
});
