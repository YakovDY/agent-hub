/** FB-82 X6: path comparison on POSIX is the old rule, on win32 the platform package's. */

import { readFileSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";
import { isAbsoluteAnyOs as contractAbsolute } from "@agent-hub/contract";
import { createPaths, isAbsoluteAnyOs as platformAbsolute } from "@agent-hub/platform/paths";
import { describe, expect, it } from "vitest";
import { isInIgnoredFolder, Membership, relativeCwdOf } from "./membership.ts";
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

describe("X6 review fixes", () => {
  const root = process.cwd();
  const ids = (rootPath: string) => [{ projectId: "prj_A", rootPath }];
  const failing = () => {
    throw new Error("ENOENT");
  };

  it("F1: a foreign-OS or relative cwd is never admitted, even with the core cwd inside a root", () => {
    const m = new Membership({ realpath: failing, platform: "darwin" });
    for (const cwd of ["C:\\x", "C:/x", "C:/../" + root, "src", "./src", "", "..", "c:\\"]) {
      expect(m.admit(cwd, ids(root)), cwd).toBeNull();
    }
    expect(m.admit(`${root}/src`, ids(root))?.relativeCwd).toBe("src");
    // the fallback keeps an unresolvable absolute cwd comparable, as before
    expect(m.resolveCwd("/a/../b")).toBe("/b");
    expect(m.resolveCwd("rel")).toBe("rel");
    const w = new Membership({ realpath: (p) => p, platform: "win32" });
    expect(w.admit("/work/app", ids("C:\\work"))).toBeNull();
    expect(w.admit("\\\\srv\\share\\x", ids("C:\\work"))).toBeNull();
    expect(w.admit("rel", ids("C:\\work"))).toBeNull();
  });

  it("F1: a relative cwd is not resolved against the core's own cwd by the real realpath", () => {
    const m = new Membership({ platform: "darwin" }); // native realpath
    expect(m.admit("src", ids(root), false)).toBeNull();
    expect(m.admit(".", ids(root), false)).toBeNull();
    expect(m.admit(root, ids(root), false)?.relativeCwd).toBe("");
  });

  it("F1: macOS admit equals the old rule for absolute cwds (generated set)", () => {
    const real = (p: string) => p;
    const m = new Membership({ realpath: real, platform: "darwin" });
    const roots = ["/a", "/a b", "/Users/\u00fc"];
    for (const cwd of BASES.filter((b) => b.startsWith("/"))) {
      const old = roots.filter((r) => oldIsUnder(cwd, r));
      const got = roots.filter((r) => m.admit(cwd, ids(r), false) !== null);
      expect(got, cwd).toEqual(old);
    }
  });

  it("F3: a UNC or device root is path_forbidden on win32", () => {
    const probe = (real: string): PathProbe => ({
      realpath: (p) => (p === "Z:\\x" ? real : p),
      isDirectory: () => true,
    });
    for (const real of ["\\\\srv\\share\\x", "\\\\?\\UNC\\srv\\share"]) {
      expect(resolveProjectRoot("Z:\\x", "C:\\Users\\Me", probe(real), "win32")).toEqual({
        ok: false,
        code: "path_forbidden",
      });
    }
    expect(
      resolveProjectRoot(
        "Z:\\x",
        "C:\\Users\\Me",
        { realpath: (p) => (p === "Z:\\x" ? "D:\\x" : p), isDirectory: () => true },
        "win32",
      ).ok,
    ).toBe(true);
  });

  it("F2: macOS refuses a Windows or `~\\` path cleanly as path_not_found", () => {
    const probe = { realpath: (p: string) => p, isDirectory: () => true };
    for (const input of ["C:\\work", "C:/work", "~\\w", "rel"]) {
      expect(resolveProjectRoot(input, "/h", probe, "darwin"), input).toEqual({
        ok: false,
        code: "path_not_found",
      });
    }
  });

  it("macOS equality: resolveProjectRoot matches the old function over a generated set", () => {
    const homes = ["/Users/me", "/Users/\u00fc"];
    const realOf = (p: string) => (p === "/link" ? "/Users/me" : p);
    const probe = { realpath: realOf, isDirectory: (p: string) => p !== "/file" };
    const old = (input: string, home: string) => {
      const expanded =
        input === "~" ? home : input.startsWith("~/") ? `${home}/${input.slice(2)}` : input;
      if (!isAbsolute(expanded)) return "path_not_found";
      const rp = realOf(expanded);
      if (!probe.isDirectory(rp)) return "path_not_directory";
      if (rp === "/" || rp === realOf(home) || rp === home) return "path_forbidden";
      return rp;
    };
    const inputs = [
      ...BASES,
      "~",
      "~/x",
      "/link",
      "/file",
      "/Users/me",
      "/Users/\u00fc",
      "/Users/me/",
      "C:\\x",
    ];
    for (const home of homes) {
      for (const input of inputs) {
        const got = resolveProjectRoot(input, home, probe, "darwin");
        const exp = old(input, home);
        const flat = got.ok ? got.rootPath : got.code;
        const expNorm =
          exp === "path_forbidden" || exp.startsWith("path_") ? exp : exp.replace(/^\/\/+/, "/");
        if (got.ok) {
          // join() normalises only the `~/x` expansion; plain absolute inputs come back verbatim
          expect(flat === exp || input.startsWith("~/")).toBe(true);
        } else {
          expect(flat, input).toBe(expNorm);
        }
      }
    }
  });

  it("the core and platform predicates differ off win32 on purpose: platform normalises, core does not", () => {
    const pp = createPaths({ platform: "darwin" });
    expect(pp.isUnder("/a/../b", "/b")).toBe(true);
    expect(isUnder("/a/../b", "/b", "darwin")).toBe(false);
    expect(pp.samePath("/a//b/", "/a/b")).toBe(true);
    expect(samePath("/a//b/", "/a/b", "darwin")).toBe(false);
    expect(pp.samePath("/A", "/a")).toBe(false);
    expect(samePath("/A", "/a", "darwin")).toBe(false);
  });

  it("F6: artifact relPath goes through relativeForDisplay", () => {
    const source = readFileSync(new URL("./artifacts.ts", import.meta.url), "utf8");
    expect(source).toContain("relPath: relativeForDisplay(relative(root, real))");
  });

  it("F7: win32 fold is a simple one-to-one upper case", () => {
    const w = createPaths({ platform: "win32" });
    expect(w.samePath("C:\\Users\\\u0406\u0457\u0454", "c:\\users\\\u0456\u0407\u0404")).toBe(true); // Cyrillic
    expect(w.samePath("C:\\\u212a", "C:\\k")).toBe(false); // Kelvin sign
    expect(w.samePath("C:\\\u017f", "C:\\s")).toBe(false); // long s
    expect(w.samePath("C:\\\u0131", "C:\\i")).toBe(false); // dotless i
    expect(w.samePath("C:\\stra\u00dfe", "C:\\STRASSE")).toBe(false);
    expect(w.samePath("C:\\\u00e9", "C:\\e\u0301")).toBe(false); // NFC vs NFD stay apart
    expect(
      w.isUnder(
        "C:\\\u041f\u0440\u043e\u0454\u043a\u0442\\src",
        "c:\\\u043f\u0440\u043e\u0454\u043a\u0442",
      ),
    ).toBe(true);
  });
});
