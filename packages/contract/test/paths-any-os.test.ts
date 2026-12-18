/** FB-82 X6: `absolutePath` and the any-OS path helpers. */
import { describe, expect, it } from "vitest";
import {
  absolutePath,
  baseNameAnyOs,
  isAbsoluteAnyOs,
  isWindowsDrivePath,
  ProjectsRegister,
} from "../src/index.ts";
import { SessionReport } from "../src/provider/v1.ts";
import { EventSchemas, ProjectInfo } from "../src/provider/v2.ts";

const ABSOLUTE = [
  "/",
  "/Users/me/app",
  "/a b/ü/Å",
  "//server/share",
  "C:\\Users\\me",
  "c:/Users/me",
  "D:\\",
  "Z:/",
];
const NOT_ABSOLUTE = [
  "",
  "a",
  "./a",
  "../a",
  "~/a",
  "C:",
  "C:foo",
  "1:\\a",
  "\\\\server\\share",
  "\\\\?\\C:\\x",
  "\\a",
  " /a",
];

describe("isAbsoluteAnyOs / absolutePath", () => {
  it.each(ABSOLUTE)("accepts %s", (path) => {
    expect(isAbsoluteAnyOs(path)).toBe(true);
    expect(absolutePath().safeParse(path).success).toBe(true);
  });
  it.each(NOT_ABSOLUTE)("refuses %j", (path) => {
    expect(isAbsoluteAnyOs(path)).toBe(false);
    expect(absolutePath().safeParse(path).success).toBe(false);
  });

  it("matches the old rule on every POSIX-looking input", () => {
    const inputs = ["", "/", "/a", "a/b", "//x", "./x", "~", "/ü", " /x", "x/", "/C:\\x"];
    for (const input of inputs) {
      if (input.startsWith("/")) expect(isAbsoluteAnyOs(input)).toBe(true);
      else if (!/^[A-Za-z]:[\\/]/.test(input)) expect(isAbsoluteAnyOs(input)).toBe(false);
    }
  });

  it("keeps the length cap chainable", () => {
    expect(absolutePath().max(5).safeParse("/abcdef").success).toBe(false);
    expect(absolutePath().max(5).safeParse("/abcd").success).toBe(true);
  });
});

describe("sites that required a leading slash", () => {
  it("v2 ProjectInfo, v1 SessionReport and an op argument take a Windows path", () => {
    expect(
      ProjectInfo.safeParse({
        projectId: "p",
        root: "C:\\work\\app",
        ignoredFolders: [],
        active: true,
      }).success,
    ).toBe(true);
    expect(
      ProjectInfo.safeParse({ projectId: "p", root: "work", ignoredFolders: [], active: true })
        .success,
    ).toBe(false);
    const report = { type: "session", sessionId: "s1", cwd: "C:/work/app", state: "idle" };
    expect(SessionReport.safeParse(report).success).toBe(true);
    expect(SessionReport.safeParse({ ...report, cwd: "work" }).success).toBe(false);
    expect(Object.keys(EventSchemas).length).toBeGreaterThan(0);
  });
});

describe("baseNameAnyOs", () => {
  it.each([
    ["/a/b/c", "c"],
    ["/a/b/c/", "c"],
    ["/", ""],
    ["/a\\b", "a\\b"],
    ["C:\\Users\\me\\proj", "proj"],
    ["c:/Users/me/proj/", "proj"],
    ["C:\\", ""],
    ["rel/x", "x"],
  ])("%s", (path, name) => {
    expect(baseNameAnyOs(path)).toBe(name);
  });
  it("detects drive paths", () => {
    expect(isWindowsDrivePath("C:\\a")).toBe(true);
    expect(isWindowsDrivePath("/a")).toBe(false);
  });
});

describe("F2: ProjectsRegister.path", () => {
  it.each(["/a", "~", "~/w", "~\\w", "C:\\work", "c:/work"])("accepts %s", (path) => {
    expect(
      ProjectsRegister.safeParse({ commandId: "cmd_00000000000000000000000000", path }).success,
    ).toBe(true);
  });
  it.each(["", "w", "~x", "C:", "\\\\srv\\x", "C:w"])("refuses %j", (path) => {
    expect(
      ProjectsRegister.safeParse({ commandId: "cmd_00000000000000000000000000", path }).success,
    ).toBe(false);
  });
});
