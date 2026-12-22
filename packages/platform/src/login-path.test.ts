import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { posixOnly } from "../../../test-support/platform.ts";
import { applyLoginPath, loginPathApplies, mergePath, resolveLoginPath } from "./login-path.ts";

const gated = posixOnly("sh stub shells and process groups");
const dir = mkdtempSync(join(tmpdir(), "login-path-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A fake login shell: runs `body` with `$1` = the flags and `$2` = the command from the core. */
function fakeShell(name: string, body: string): string {
  const path = join(dir, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

/** The markers the core put into the command, taken from `$2`; prints `$1` between them. */
const PRINT = `
open=$(printf '%s' "$2" | sed -n "s/.*'\\(__AH_[0-9a-f]*_BEGIN__\\)'.*/\\1/p")
close=$(printf '%s' "$2" | sed -n "s/.*'\\(__AH_[0-9a-f]*_END__\\)'.*/\\1/p")
`;

describe("mergePath", () => {
  it("own entries first, then absolute login entries, no duplicates or empties", () => {
    expect(mergePath("/svc/bin::/usr/bin", "/usr/bin:/opt/x:rel/bin:./y::/opt/x:/home/u/bin")).toBe(
      "/svc/bin:/usr/bin:/opt/x:/home/u/bin",
    );
  });
  it("keeps the current PATH when the login PATH is empty", () => {
    expect(mergePath("/a:/b", "")).toBe("/a:/b");
  });
});

describe("loginPathApplies", () => {
  it("macOS and Linux only", () => {
    expect(loginPathApplies("darwin")).toBe(true);
    expect(loginPathApplies("linux")).toBe(true);
    expect(loginPathApplies("win32")).toBe(false);
  });
});

gated.describe("resolveLoginPath", () => {
  const env = (shell: string) => ({ SHELL: shell, HOME: dir, PATH: "/usr/bin:/bin" });

  it("finds the PATH between the markers amid rc noise", async () => {
    const shell = fakeShell(
      "noise",
      `${PRINT}echo "welcome banner"; printf '%s' "$open/a/bin:/b/bin$close"; echo "bye"`,
    );
    expect(await resolveLoginPath({ env: env(shell) })).toEqual({
      ok: true,
      path: "/a/bin:/b/bin",
    });
  });

  it("passes -ilc, TERM=dumb and the current PATH", async () => {
    const shell = fakeShell("args", `${PRINT}printf '%s' "$open$1 $TERM $PATH$close"`);
    expect(await resolveLoginPath({ env: env(shell) })).toEqual({
      ok: true,
      path: "-ilc dumb /usr/bin:/bin",
    });
  });

  it("times out and kills the shell", async () => {
    const shell = fakeShell("slow", "sleep 30");
    const started = Date.now();
    expect(await resolveLoginPath({ env: env(shell), timeoutMs: 200 })).toEqual({
      ok: false,
      code: "timeout",
    });
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it("reports a failing shell and a missing marker by code", async () => {
    expect(await resolveLoginPath({ env: env(fakeShell("fail", "exit 3")) })).toEqual({
      ok: false,
      code: "shell_failed",
    });
    expect(await resolveLoginPath({ env: env(fakeShell("quiet", "echo hi")) })).toEqual({
      ok: false,
      code: "no_marker",
    });
  });

  it("fails with no_shell when SHELL is relative and the fallback is absent", async () => {
    expect(
      await resolveLoginPath({ env: { SHELL: "zsh", PATH: "/x" }, exists: () => false }),
    ).toEqual({ ok: false, code: "no_shell" });
  });
});

gated.describe("applyLoginPath", () => {
  it("merges into the given environment and counts the new entries", async () => {
    const shell = fakeShell(
      "apply",
      `${PRINT}printf '%s' "$open/svc/bin:/nvm/bin:rel:/nvm/bin$close"`,
    );
    const target: NodeJS.ProcessEnv = { SHELL: shell, PATH: "/svc/bin:/usr/bin" };
    expect(await applyLoginPath(target)).toEqual({ ok: true, added: 1 });
    expect(target.PATH).toBe("/svc/bin:/usr/bin:/nvm/bin");
  });

  it("leaves PATH alone on failure", async () => {
    const target: NodeJS.ProcessEnv = { SHELL: fakeShell("bad", "exit 1"), PATH: "/svc/bin" };
    expect(await applyLoginPath(target)).toEqual({ ok: false, code: "shell_failed" });
    expect(target.PATH).toBe("/svc/bin");
  });
});
