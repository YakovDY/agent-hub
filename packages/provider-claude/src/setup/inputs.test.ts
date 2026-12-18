/** FB-82 X7: where setup finds the `claude` binary on win32 (POSIX rules are covered by the CLI tests). */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveClaudeBin } from "./inputs.ts";

describe("resolveClaudeBin on win32", () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "ah-inputs-"));
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  const ctx = (claudeBin?: string) =>
    ({
      platform: "win32",
      userHome: home,
      env: { Path: "C:\\none" },
      options: claudeBin === undefined ? {} : { claudeBin },
      config: {},
    }) as never;

  it("keeps a configured absolute exe, and refuses a .cmd that names no exe", () => {
    expect(resolveClaudeBin(ctx("C:\\Tools\\claude.exe"))).toBe("C:\\Tools\\claude.exe");
    expect(resolveClaudeBin(ctx("C:\\Tools\\claude.cmd"))).toBeNull();
  });

  it("finds claude.exe in ~/.local/bin, never the extensionless file, else looks on Path", () => {
    const bin = join(home, ".local", "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "claude"), "");
    expect(resolveClaudeBin(ctx())).toBeNull();
    writeFileSync(join(bin, "claude.exe"), "");
    expect(resolveClaudeBin(ctx())).toBe(join(bin, "claude.exe"));
  });
});
