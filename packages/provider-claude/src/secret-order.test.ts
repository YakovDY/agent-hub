/**
 * FB-82 X10 (M4): every secret a writer creates gets its own access list before it holds the
 * secret. On win32 `prepareSecretSync` creates the temp file empty and sets its list; the spy
 * records what the file holds at that moment (nothing). POSIX order is untouched: the same call
 * is a no-op there.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileGuard } from "@agent-hub/platform/fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureHookToken } from "./hook-ingress/token.ts";
import { ensureHostToken } from "./host-link/token.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sec-"));
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

function spyOnPrepare() {
  const seen: Array<{ path: string; content: string | null }> = [];
  vi.spyOn(fileGuard, "prepareSecretSync").mockImplementation((path: string) => {
    seen.push({ path, content: existsSync(path) ? readFileSync(path, "utf8") : null });
  });
  return seen;
}

describe("new secrets are prepared before they are written", () => {
  it("host.token", () => {
    const seen = spyOnPrepare();
    const token = ensureHostToken(join(dir, "host.token"));
    expect(seen).toHaveLength(1);
    expect(seen[0]?.path).toContain("host.token");
    expect(seen[0]?.content).toBeNull();
    expect(readFileSync(join(dir, "host.token"), "utf8")).toBe(`${token}\n`);
  });

  it("hook.token", () => {
    const seen = spyOnPrepare();
    ensureHookToken(join(dir, "hook.token"));
    expect(seen).toHaveLength(1);
    expect(seen[0]?.content).toBeNull();
    expect(readFileSync(join(dir, "hook.token"), "utf8")).toMatch(/^Authorization: Bearer /);
  });

  it("a token that already exists is not rewritten or prepared", () => {
    ensureHostToken(join(dir, "host.token"));
    const seen = spyOnPrepare();
    ensureHostToken(join(dir, "host.token"));
    expect(seen).toEqual([]);
  });

  it("a failed preparation stops the write: no secret lands in the file", () => {
    vi.spyOn(fileGuard, "prepareSecretSync").mockImplementation(() => {
      throw new Error("could not make it private");
    });
    expect(() => ensureHostToken(join(dir, "host.token"))).toThrow(/private/);
    expect(existsSync(join(dir, "host.token"))).toBe(false);
    expect(existsSync(join(dir, `host.token.${process.pid}.tmp`))).toBe(false);
  });
});
