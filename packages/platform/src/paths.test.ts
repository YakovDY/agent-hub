import { describe, expect, it } from "vitest";
import { createPaths, isAbsoluteAnyOs } from "./paths.ts";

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
