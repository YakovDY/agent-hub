import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "./config.ts";
import { writeAutoInstall } from "./config-write.ts";

describe("updates.autoInstall in config.json (FB-108)", () => {
  let dir: string;
  let path: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ah-config-"));
    path = join(dir, "config.json");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const written = () => JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;

  it("is off by default", () => {
    expect(loadConfig(path, 0).config.updates.autoInstall).toBe(false);
    writeFileSync(path, JSON.stringify({ updates: { auto: false } }));
    expect(loadConfig(path, 0).config.updates.autoInstall).toBe(false);
  });

  it("is written with every other key and the file's permissions kept", () => {
    writeFileSync(path, JSON.stringify({ apiPort: 47900, updates: { auto: false }, mine: 1 }));
    chmodSync(path, 0o640);
    writeAutoInstall(path, true);
    expect(written()).toEqual({
      apiPort: 47900,
      updates: { auto: false, autoInstall: true },
      mine: 1,
    });
    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o640);
    const read = loadConfig(path, 0);
    expect(read.config.updates.autoInstall).toBe(true);
    expect(read.unknownKeys).toEqual(["mine"]);
    writeAutoInstall(path, false);
    expect(written().updates).toEqual({ auto: false, autoInstall: false });
  });

  it("creates a missing file and leaves a broken one alone", () => {
    writeAutoInstall(path, true);
    expect(written()).toEqual({ updates: { autoInstall: true } });
    writeFileSync(path, "[1]");
    expect(() => writeAutoInstall(path, true)).toThrow();
    expect(readFileSync(path, "utf8")).toBe("[1]");
  });
});
