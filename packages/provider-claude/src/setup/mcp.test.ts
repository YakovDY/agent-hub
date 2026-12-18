import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mcpAdd, mcpAddArgs, runClaude } from "./mcp.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mcp-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const env = (nodePath: string, share: string) => ({
  env: { PATH: "/usr/bin:/bin" },
  nodePath,
  mcpShareMain: share,
});

describe("runClaude (FB-82 X10: the resolved executable, never a shell)", () => {
  it("passes every argument to the program as one word, whatever it holds", async () => {
    const out = join(dir, "args.txt");
    const bin = join(dir, "claude");
    writeFileSync(bin, `#!/bin/sh\nfor a in "$@"; do printf '[%s]\\n' "$a"; done > '${out}'\n`);
    chmodSync(bin, 0o755);
    const node = "/opt/my node/Вузол; touch pwned/node";
    const share = join(dir, "share main.js");
    const result = await mcpAdd(env(node, share), bin);
    expect(result.ok).toBe(true);
    expect(readFileSync(out, "utf8").split("\n").filter(Boolean)).toEqual(
      mcpAddArgs(env(node, share)).map((word) => `[${word}]`),
    );
    expect(existsSync(join(dir, "pwned"))).toBe(false);
  });

  it("a .cmd or .bat shim is refused before anything is spawned", async () => {
    for (const name of ["claude.cmd", "CLAUDE.BAT"]) {
      const marker = join(dir, `${name}.ran`);
      const shim = join(dir, name);
      writeFileSync(shim, `#!/bin/sh\ntouch '${marker}'\n`);
      chmodSync(shim, 0o755);
      const result = await runClaude(env("/n", "/s"), shim, ["mcp", "get", "agent-hub"]);
      expect(result).toMatchObject({ ok: false, code: "SHIM" });
      expect(result.stderr).toContain("set claudeBin to claude.exe");
      expect(existsSync(marker)).toBe(false);
    }
  });

  it("a program that does not exist is a result, not a throw", async () => {
    const result = await runClaude(env("/n", "/s"), join(dir, "missing"), ["--version"]);
    expect(result).toMatchObject({ ok: false, code: "ENOENT" });
  });
});
