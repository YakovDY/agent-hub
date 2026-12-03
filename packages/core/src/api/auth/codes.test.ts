import { describe, expect, it } from "vitest";
import {
  displayCode,
  normalizeCode,
  PAIRING_CODE_TTL_MS,
  PAIRING_REMEMBER_MS,
  PairingCodes,
} from "./codes.ts";

function setup() {
  const clock = { now: 1_000_000 };
  const codes = new PairingCodes({ now: () => clock.now });
  return { clock, codes };
}

describe("pairing codes", () => {
  it("issues 8 Crockford base32 characters shown as XXXX-XXXX, valid 5 minutes", () => {
    const { clock, codes } = setup();
    const seen = new Set<string>();
    for (let i = 0; i < 200; i += 1) {
      const issued = codes.create();
      expect(issued.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
      expect(issued.expiresAt).toBe(clock.now + PAIRING_CODE_TTL_MS);
      seen.add(issued.code);
    }
    expect(seen.size).toBe(200);
  });

  it("accepts the code with or without the dash, in any case, and Crockford look-alikes", () => {
    expect(normalizeCode("k7qm-2xrt")).toBe("K7QM2XRT");
    expect(normalizeCode("K7QM 2XRT")).toBe("K7QM2XRT");
    expect(normalizeCode("o1il-0000")).toBe("0111" + "0000");
    expect(displayCode("K7QM2XRT")).toBe("K7QM-2XRT");

    const { codes } = setup();
    const { code } = codes.create();
    const lower = code.replace("-", "").toLowerCase();
    expect(codes.check(lower, "local")).toEqual({ ok: true, code: code.replace("-", "") });
  });

  it("is single use: a consumed code is pairing_code_invalid", () => {
    const { codes } = setup();
    const { code } = codes.create();
    const check = codes.check(code, "local");
    expect(check.ok).toBe(true);
    if (check.ok) codes.consume(check.code);
    expect(codes.check(code, "local")).toEqual({ ok: false, error: "pairing_code_invalid" });
  });

  it("expires after 5 minutes (pairing_code_expired), then is forgotten after an hour", () => {
    const { clock, codes } = setup();
    const { code } = codes.create();
    clock.now += PAIRING_CODE_TTL_MS - 1;
    expect(codes.check(code, "local").ok).toBe(true);
    clock.now += 1;
    expect(codes.check(code, "local")).toEqual({ ok: false, error: "pairing_code_expired" });
    clock.now += PAIRING_REMEMBER_MS;
    expect(codes.check(code, "local")).toEqual({ ok: false, error: "pairing_code_invalid" });
  });

  it("locks every outstanding code on the 5th wrong try since the last code was created", () => {
    const { codes } = setup();
    const a = codes.create();
    const b = codes.create();
    for (let i = 0; i < 4; i += 1) {
      expect(codes.check("ZZZZ-ZZZZ", "local")).toEqual({
        ok: false,
        error: "pairing_code_invalid",
      });
    }
    expect(codes.openCount()).toBe(2);
    expect(codes.check("ZZZZ-ZZZY", "local")).toEqual({ ok: false, error: "pairing_code_invalid" });
    expect(codes.openCount()).toBe(0);
    expect(codes.check(a.code, "local")).toEqual({ ok: false, error: "pairing_locked" });
    expect(codes.check(b.code, "local")).toEqual({ ok: false, error: "pairing_locked" });

    // A new code starts a new count and is not locked.
    const c = codes.create();
    expect(codes.check(c.code, "local").ok).toBe(true);
  });

  it("resets the wrong-try count when a code is created", () => {
    const { codes } = setup();
    codes.create();
    for (let i = 0; i < 4; i += 1) codes.check("nope", "local");
    const fresh = codes.create();
    for (let i = 0; i < 4; i += 1) codes.check("nope", "local");
    expect(codes.check(fresh.code, "local").ok).toBe(true);
  });

  it("does not lock an expired or used code (they keep their own answer)", () => {
    const { clock, codes } = setup();
    const used = codes.create();
    const usedCheck = codes.check(used.code, "local");
    if (usedCheck.ok) codes.consume(usedCheck.code);
    const expired = codes.create();
    clock.now += PAIRING_CODE_TTL_MS;
    for (let i = 0; i < 5; i += 1) codes.check("nope", "local");
    expect(codes.check(used.code, "local")).toEqual({ ok: false, error: "pairing_code_invalid" });
    expect(codes.check(expired.code, "local")).toEqual({
      ok: false,
      error: "pairing_code_expired",
    });
  });
});
