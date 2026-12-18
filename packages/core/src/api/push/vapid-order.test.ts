import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileGuard } from "@agent-hub/platform/fs";
import { afterEach, expect, it, vi } from "vitest";
import { ensureVapid } from "./vapid.ts";

let dir = "";
afterEach(() => {
  vi.restoreAllMocks();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

it("FB-82 X10: vapid.json gets its own list before the private key is written", () => {
  dir = mkdtempSync(join(tmpdir(), "vap-"));
  const seen: Array<string | null> = [];
  vi.spyOn(fileGuard, "prepareSecretSync").mockImplementation((path: string) => {
    seen.push(existsSync(path) ? readFileSync(path, "utf8") : null);
  });
  const out = ensureVapid(join(dir, "vapid.json"));
  expect(out.created).toBe(true);
  expect(seen).toEqual([null]);
});
