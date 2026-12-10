import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ensureHookToken, parseHookToken } from "./token.ts";

describe("hook.token", () => {
  let dir: string;
  let path: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ah-token-"));
    path = join(dir, "hook.token");
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("creates one header line with a 43-char base64url token, mode 0600", () => {
    const token = ensureHookToken(path);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(readFileSync(path, "utf8")).toBe(`Authorization: Bearer ${token}\n`);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("reuses a valid token and restores mode 0600", () => {
    const token = ensureHookToken(path);
    writeFileSync(path, `Authorization: Bearer ${token}\n`, { mode: 0o644 });
    expect(ensureHookToken(path)).toBe(token);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("replaces a malformed file", () => {
    writeFileSync(path, "Authorization: Bearer short\n", { mode: 0o644 });
    const token = ensureHookToken(path);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(parseHookToken(readFileSync(path, "utf8"))).toBe(token);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("parses exactly one header line", () => {
    const token = "a".repeat(43);
    expect(parseHookToken(`Authorization: Bearer ${token}`)).toBe(token);
    expect(parseHookToken(`Authorization: Bearer ${token}\r\n`)).toBe(token);
    expect(parseHookToken(`Authorization: Bearer ${token}\nX-Other: 1\n`)).toBeNull();
    expect(parseHookToken(`authorization: bearer ${token}\n`)).toBeNull();
    expect(parseHookToken(`Authorization: Bearer ${token}=\n`)).toBeNull();
  });
});
