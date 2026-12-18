/** FB-82 X6: path comparison on POSIX is the old rule, on win32 the platform package's. */

import { relative, sep } from "node:path";
import { isAbsoluteAnyOs as contractAbsolute } from "@agent-hub/contract";
import { isAbsoluteAnyOs as platformAbsolute } from "@agent-hub/platform/paths";
import { describe, expect, it } from "vitest";
import { isInIgnoredFolder, relativeCwdOf } from "./membership.ts";
import { isFilesystemRoot, isUnder, nests, relativeForDisplay, samePath } from "./paths.ts";
import {
  defaultProjectName,
  expandUserPath,
  resolveProjectRoot,
  rootConflict,
} from "./projects.ts";

// The code as it was before X6 (copied), for the equality tests.
const oldIsUnder = (path: string, root: string): boolean => {
  if (path === root) return true;
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
  return path.startsWith(prefix);
};
const oldNests = (a: string, b: string): boolean => a.startsWith(`${b}/`) || b.startsWith(`${a}/`);

const BASES = [
  "/",
  "/a",
  "/a/",
  "/a/b",
  "/a/b/",
  "/A",
  "/A/B",
  "/a/B",
  "/a b",
  "/a b/c",
  "/a/../b",
  "/a/./b",
  "//a",
  "/a//b",
  "/a/b/..",
  "/ab",
  "/a/bc",
  "/Users/ü",
  "/Users/\u00fc", // NFC
  "/Users/u\u0308", // NFD
  "/Users/\u00dc",
  "/Users/U\u0308",
  "/a\\b",
  "/a/b\\c",
  "relative/x",
  "",
];

describe("macOS and Linux: identical to the old predicates over a generated set", () => {
  for (const platform of ["darwin", "linux"]) {
    it(`${platform}: isUnder, samePath, nests`, () => {
      let checked = 0;
      for (const a of BASES) {
        for (const b of BASES) {
          expect(isUnder(a, b, platform), `${a} under ${b}`).toBe(oldIsUnder(a, b));
          expect(samePath(a, b, platform), `${a} = ${b}`).toBe(a === b);
          expect(nests(a, b, platform), `${a} nests ${b}`).toBe(oldNests(a, b));
          checked += 1;
        }
      }
      expect(checked).toBe(BASES.length ** 2);
    });
  }

  it("rootConflict and the root check keep their old answers", () => {
    const roots = ["/a", "/a/b", "/x y", "/Users/\u00fc"];
    for (const candidate of BASES) {
      const old = roots.includes(candidate)
        ? "path_already_registered"
        : roots.some((r) => oldNests(candidate, r))
          ? "path_overlaps"
          : null;
      expect(rootConflict(candidate, roots, "darwin"), candidate).toBe(old);
      expect(isFilesystemRoot(candidate, "darwin")).toBe(candidate === "/");
    }
  });

  it("expandUserPath ignores `~\\` off Windows and keeps `~/`", () => {
    expect(expandUserPath("~\\x", "/h", "darwin")).toBe("~\\x");
    expect(expandUserPath("~/x", "/h", "darwin")).toBe("/h/x");
    expect(expandUserPath("~", "/h", "darwin")).toBe("/h");
    expect(expandUserPath("~/x", "/h")).toBe("/h/x");
  });

  it("relative paths and the ignored-folder test are unchanged", () => {
    for (const [root, cwd] of [
      ["/a", "/a/b/c"],
      ["/a", "/a"],
      ["/a/b", "/a"],
    ] as const) {
      expect(relativeCwdOf(root, cwd)).toBe(relative(root, cwd));
    }
    expect(relativeForDisplay("b\\c", "darwin")).toBe("b\\c");
    expect(isInIgnoredFolder("Node/x", ["node"], "darwin")).toBe(false);
    expect(isInIgnoredFolder("node/x", ["node"], "darwin")).toBe(true);
  });

  it("the default project name of a POSIX path is its basename", () => {
    expect(defaultProjectName("/Users/me/app")).toBe("app");
    expect(defaultProjectName("/Users/me/app/")).toBe("app");
    expect(defaultProjectName("/a\\b")).toBe("a\\b");
  });
});

describe("win32 through the injected platform", () => {
  const w = "win32";
  it.each([
    ["C:\\Work\\App", "c:/work/app", true],
    ["C:\\Work\\App\\", "C:\\Work\\App", true],
    ["C:\\Work\\App\\src", "c:\\work\\app", true],
    ["C:/Work/App/src/x", "C:\\Work\\App", true],
    ["C:\\Work\\Apple", "C:\\Work\\App", false],
    ["C:\\Work", "C:\\Work\\App", false],
    ["D:\\Work\\App", "C:\\Work\\App", false],
    ["C:\\Work\\App\\..\\Other", "C:\\Work\\App", false],
    ["C:\\", "C:\\", true],
    ["C:\\x", "C:\\", true],
  ])("isUnder %s in %s = %s", (child, parent, expected) => {
    expect(isUnder(child, parent, w)).toBe(expected);
  });

  it("samePath, nests, root", () => {
    expect(samePath("C:\\A\\B", "c:/a/b/", w)).toBe(true);
    expect(samePath("C:\\A", "C:\\B", w)).toBe(false);
    expect(nests("C:\\a\\b", "c:\\A", w)).toBe(true);
    expect(nests("C:\\a", "C:\\ab", w)).toBe(false);
    expect(isFilesystemRoot("C:\\", w)).toBe(true);
    expect(isFilesystemRoot("c:", w)).toBe(true);
    expect(isFilesystemRoot("C:\\x", w)).toBe(false);
  });

  it("project root rules: drive root and home are forbidden, `~\\` expands", () => {
    const probe = { realpath: (p: string) => p, isDirectory: () => true };
    const home = "C:\\Users\\Me";
    expect(resolveProjectRoot("C:\\", home, probe, w)).toEqual({
      ok: false,
      code: "path_forbidden",
    });
    expect(resolveProjectRoot("c:\\users\\me", home, probe, w)).toEqual({
      ok: false,
      code: "path_forbidden",
    });
    expect(resolveProjectRoot("C:\\Work\\App", home, probe, w)).toEqual({
      ok: true,
      rootPath: "C:\\Work\\App",
    });
    expect(resolveProjectRoot("rel", home, probe, w)).toEqual({
      ok: false,
      code: "path_not_found",
    });
    expect(rootConflict("c:\\work\\app", ["C:\\Work\\App"], w)).toBe("path_already_registered");
    expect(rootConflict("C:\\Work\\App\\sub", ["C:\\Work\\App"], w)).toBe("path_overlaps");
    expect(rootConflict("C:\\Work", ["C:\\Work\\App"], w)).toBe("path_overlaps");
    expect(rootConflict("C:\\Other", ["C:\\Work\\App"], w)).toBeNull();
    expect(expandUserPath("~\\x", home, w).endsWith("x")).toBe(true);
    expect(expandUserPath("~\\x", home, w)).not.toBe("~\\x");
  });

  it("ignored folders compare case-insensitively with `/` or `\\` relative paths", () => {
    expect(isInIgnoredFolder("Node_Modules/x", ["node_modules"], w)).toBe(true);
    expect(isInIgnoredFolder("node_modules\\x", ["node_modules"], w)).toBe(true);
    expect(isInIgnoredFolder("src", ["node_modules"], w)).toBe(false);
    expect(relativeForDisplay("a\\b\\c", w)).toBe("a/b/c");
  });

  it("names a Windows project by its last segment even on a POSIX core", () => {
    expect(defaultProjectName("C:\\Work\\App")).toBe("App");
    expect(defaultProjectName("c:/Work/App/")).toBe("App");
  });
});

describe("the contract and the platform package agree on absolute paths", () => {
  it("same answers over a table", () => {
    for (const p of [
      "/",
      "/a",
      "C:\\a",
      "c:/a",
      "C:",
      "C:a",
      "\\\\s\\x",
      "\\\\?\\C:\\x",
      "a",
      "",
      "~/a",
      "1:/a",
    ]) {
      expect(contractAbsolute(p), p).toBe(platformAbsolute(p));
    }
  });
});
