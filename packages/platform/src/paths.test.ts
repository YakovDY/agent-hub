import { describe, expect, it } from "vitest";
import { createPaths, envValue, isAbsoluteAnyOs } from "./paths.ts";

const fakeHome = () => "/fallback";

describe("home and state dir", () => {
  it("uses HOME on darwin and linux, os.homedir when empty", () => {
    for (const platform of ["darwin", "linux"]) {
      expect(createPaths({ platform, env: { HOME: "/Users/u" } }).homeDir()).toBe("/Users/u");
      expect(createPaths({ platform, env: { HOME: "" }, homedir: fakeHome }).homeDir()).toBe(
        "/fallback",
      );
      expect(createPaths({ platform, env: {}, homedir: fakeHome }).homeDir()).toBe("/fallback");
    }
  });
  it("uses USERPROFILE on win32", () => {
    const env = { USERPROFILE: "C:\\Users\\u" };
    expect(createPaths({ platform: "win32", env }).homeDir()).toBe("C:\\Users\\u");
    expect(createPaths({ platform: "win32", env: {}, homedir: fakeHome }).homeDir()).toBe(
      "/fallback",
    );
  });
  it("expands ~", () => {
    const p = createPaths({ platform: "linux", env: { HOME: "/h" } });
    expect(p.expandHome("~")).toBe("/h");
    expect(p.expandHome("~/x")).toBe("/h/x");
    expect(p.expandHome("~\\x")).toBe("~\\x");
    expect(p.expandHome("~user/x")).toBe("~user/x");
    const w = createPaths({ platform: "win32", env: { USERPROFILE: "C:\\u" } });
    expect(w.expandHome("~\\x")).toBe("C:\\u\\x");
    expect(w.expandHome("~/x")).toBe("C:\\u\\x");
    expect(w.expandHome("~user")).toBe("~user");
  });
  it("resolves the state dir", () => {
    const env = { HOME: "/h" };
    expect(createPaths({ platform: "darwin", env }).stateDir()).toBe("/h/.agent-hub");
    expect(
      createPaths({ platform: "darwin", env: { ...env, AGENT_HUB_HOME: "~/hh" } }).stateDir(),
    ).toBe("/h/hh");
    expect(
      createPaths({ platform: "linux", env: { ...env, AGENT_HUB_HOME: "/abs/x/" } }).stateDir(),
    ).toBe("/abs/x");
  });
});

describe("isAbsoluteAnyOs", () => {
  it("matches the matrix", () => {
    const cases: [string, boolean][] = [
      ["/a", true],
      ["C:\\a", true],
      ["c:/a", true],
      ["\\\\srv\\s", false],
      ["\\\\?\\C:\\a", false],
      ["C:a", false],
      ["a/b", false],
    ];
    for (const [input, expected] of cases) expect(isAbsoluteAnyOs(input), input).toBe(expected);
  });
});

describe("samePath / isUnder", () => {
  it("is case-insensitive with either separator on win32", () => {
    const w = createPaths({ platform: "win32", env: {} });
    expect(w.samePath("C:\\A\\b", "c:/a/B")).toBe(true);
    expect(w.isUnder("C:\\A\\b\\c", "c:/a/B")).toBe(true);
    expect(w.isUnder("C:\\A\\bc", "c:/a/b")).toBe(false);
  });
  it("is case-sensitive on darwin and linux", () => {
    for (const platform of ["darwin", "linux"]) {
      const p = createPaths({ platform, env: {} });
      expect(p.samePath("/a/B", "/a/b")).toBe(false);
      expect(p.samePath("/a/b/", "/a/b")).toBe(true);
      expect(p.isUnder("/a/b", "/a/b")).toBe(true);
      expect(p.isUnder("/a/b/c", "/a/b")).toBe(true);
      expect(p.isUnder("/a/bc", "/a/b")).toBe(false);
    }
  });
});

describe("resolveExecutable", () => {
  it("finds the first executable file on PATH (posix)", () => {
    const files = new Set(["/b/claude", "/c/claude"]);
    const p = createPaths({
      platform: "linux",
      env: { PATH: "/a::/b:/c" },
      isFile: (x) => files.has(x),
      isExecutable: (x) => x === "/c/claude",
    });
    expect(p.resolveExecutable("claude")).toBe("/c/claude");
    expect(p.resolveExecutable("nope")).toBeNull();
    expect(p.resolveExecutable("/c/claude")).toBe("/c/claude");
    expect(p.resolveExecutable("/b/claude")).toBeNull();
  });
  it("tries PATHEXT on win32 with a case-insensitive env key", () => {
    const files = new Set(["C:\\bin\\claude.EXE", "C:\\bin\\tool.cmd"]);
    const p = createPaths({
      platform: "win32",
      env: { Path: "C:\\bin", PATHEXT: ".EXE;.CMD" },
      isFile: (x) => files.has(x),
    });
    expect(p.resolveExecutable("claude")).toBe("C:\\bin\\claude.EXE");
    expect(p.resolveExecutable("tool.cmd")).toBe("C:\\bin\\tool.cmd");
    expect(p.resolveExecutable("missing")).toBeNull();
  });
  it("defaults PATHEXT on win32", () => {
    const p = createPaths({
      platform: "win32",
      env: { PATH: "C:\\bin" },
      isFile: (x) => x === "C:\\bin\\a.BAT",
    });
    expect(p.resolveExecutable("a")).toBe("C:\\bin\\a.BAT");
  });
});

describe("envValue and AGENT_HUB_HOME", () => {
  it("matches keys case-insensitively on win32 only", () => {
    expect(envValue({ Path: "x" }, "PATH", "win32")).toBe("x");
    expect(envValue({ Path: "x" }, "PATH", "darwin")).toBeUndefined();
    expect(envValue({}, "PATH", "win32")).toBeUndefined();
  });
  it("reads AGENT_HUB_HOME case-insensitively on win32", () => {
    const env = { USERPROFILE: "C:\\u", agent_hub_home: "D:\\hub" };
    expect(createPaths({ platform: "win32", env }).stateDir()).toBe("D:\\hub");
    const posix = { HOME: "/h", agent_hub_home: "/x" };
    expect(createPaths({ platform: "linux", env: posix }).stateDir()).toBe("/h/.agent-hub");
  });
});

describe("resolveProgram", () => {
  const dir = "C:\\npm";
  const shim = (text: string, files: string[]) =>
    createPaths({
      platform: "win32",
      env: { PATH: dir },
      isFile: (f) => f.toLowerCase() === `${dir}\\claude.cmd`.toLowerCase() || files.includes(f),
      readText: () => text,
    });
  const exe = `${dir}\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe`;
  it("unwraps an npm shim to the exe it names", () => {
    const text = `@ECHO off\r\nIF EXIST "%dp0%\\node.exe" (SET "_prog=%dp0%\\node.exe")\r\n"%_prog%" "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe" %*\r\n`;
    expect(shim(text, [exe]).resolveProgram("claude")).toBe(exe);
    expect(shim(text.replaceAll("%dp0%", "%~dp0"), [exe]).resolveProgram("claude")).toBe(exe);
  });
  it("is null when the shim has no existing exe target", () => {
    const js = `"%_prog%" "%dp0%\\node_modules\\x\\cli.js" %*`;
    expect(shim(js, []).resolveProgram("claude")).toBeNull();
    expect(shim(`"%dp0%\\bin\\claude.exe"`, []).resolveProgram("claude")).toBeNull();
  });
  it("returns an exe hit and POSIX hits unchanged", () => {
    const w = createPaths({
      platform: "win32",
      env: { PATH: dir },
      isFile: (f) => f.toLowerCase() === `${dir}\\a.exe`.toLowerCase(),
    });
    expect(w.resolveProgram("a")?.toLowerCase()).toBe(`${dir}\\a.exe`.toLowerCase());
    const p = createPaths({
      platform: "linux",
      env: { PATH: "/b" },
      isFile: () => true,
      isExecutable: () => true,
    });
    expect(p.resolveProgram("a")).toBe("/b/a");
  });
});
