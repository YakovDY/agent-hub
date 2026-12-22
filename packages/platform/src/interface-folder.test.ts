import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, parse } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { posixOnly } from "../../../test-support/platform.ts";
import {
  checkInterfaceFolder,
  checkNewInterfaceFolder,
  type InterfaceGuards,
  installGuardsOf,
  interfaceFile,
  parseInterfaceDir,
} from "./interface-folder.ts";

describe("the interfaceDir value", () => {
  const posix = { platform: "darwin", env: { HOME: "/Users/me" } };
  const win = { platform: "win32", env: { USERPROFILE: "C:\\Users\\me" } };

  it("is none when absent or null, without a problem", () => {
    expect(parseInterfaceDir(undefined)).toEqual({ dir: null, problem: null });
    expect(parseInterfaceDir(null)).toEqual({ dir: null, problem: null });
  });

  it("takes an absolute path and expands ~", () => {
    expect(parseInterfaceDir("/srv/ui", posix).dir).toBe("/srv/ui");
    expect(parseInterfaceDir("~/ui/dist", posix).dir).toBe("/Users/me/ui/dist");
    expect(parseInterfaceDir("C:\\ui\\dist", win).dir).toBe("C:\\ui\\dist");
    expect(parseInterfaceDir("C:/ui", win).dir).toBe("C:\\ui");
    expect(parseInterfaceDir("~\\ui", win).dir).toBe("C:\\Users\\me\\ui");
    expect(parseInterfaceDir("\\\\server\\share\\ui", win).dir).toBe("\\\\server\\share\\ui");
  });

  it("means none, with a reason, for a wrong type or a relative path", () => {
    for (const raw of [1, true, {}, ["/x"]]) {
      expect(parseInterfaceDir(raw, posix)).toEqual({
        dir: null,
        problem: "the value is not a string",
      });
    }
    for (const [raw, deps] of [
      ["", posix],
      ["ui/dist", posix],
      ["./ui", posix],
      ["~other/ui", posix],
      ["/a\0b", posix],
      ["ui\\dist", win],
      ["C:ui", win],
      ["\\ui", win],
    ] as const) {
      expect(parseInterfaceDir(raw, deps).dir, raw).toBeNull();
      expect(parseInterfaceDir(raw, deps).problem, raw).toBe("the path is not absolute");
    }
  });
});

describe("the interface folder", () => {
  let base: string;
  let guards: InterfaceGuards;
  let ui: string;

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), "ah-ui-"));
    guards = {
      homeDir: join(base, "home"),
      stateDir: join(base, "home", "state"),
      installDir: join(base, "install", "root"),
    };
    ui = join(base, "home", "ui");
    for (const dir of [guards.stateDir, guards.installDir, ui]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(ui, "index.html"), "<!doctype html>");
  });
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  const problem = (dir: string): string => {
    const check = checkInterfaceFolder(dir, guards);
    return check.ok ? "" : check.problem;
  };
  const withIndex = (dir: string): string => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "index.html"), "<!doctype html>");
    return dir;
  };

  it("accepts a folder with an index.html", () => {
    expect(checkInterfaceFolder(ui, guards).ok).toBe(true);
  });

  it("refuses what is missing, a file, and a folder without index.html", () => {
    expect(problem(join(base, "none"))).toContain("does not exist");
    expect(problem(join(ui, "index.html"))).toBe("it is not a folder");
    rmSync(join(ui, "index.html"));
    expect(problem(ui)).toBe("it has no readable index.html");
    mkdirSync(join(ui, "index.html"));
    expect(problem(ui)).toBe("it has no readable index.html");
  });

  it("refuses the disk root, the home, the state folder, the install and what holds them", () => {
    expect(problem(parse(base).root)).toBe("it is the disk root");
    expect(problem(withIndex(guards.homeDir))).toContain("home folder");
    expect(problem(withIndex(base))).toContain("home folder");
    expect(problem(withIndex(guards.stateDir))).toContain("hub's own state");
    expect(problem(withIndex(join(guards.stateDir, "uploads")))).toContain("hub's own state");
    expect(problem(withIndex(guards.installDir))).toContain("hub's install");
    expect(problem(withIndex(join(base, "install")))).toContain("hub's install");
    // Inside the install is served: a checkout's example lives there.
    expect(problem(withIndex(join(guards.installDir, "examples", "ui")))).toBe("");
  });

  it("refuses a source folder", () => {
    for (const name of ["package.json", ".git", "node_modules"]) {
      writeFileSync(join(ui, name), "");
      expect(problem(ui), name).toContain("this is the source");
      rmSync(join(ui, name));
    }
  });

  posixOnly("symlinks need rights on Windows").it("judges links by their real path", () => {
    symlinkSync(guards.homeDir, join(base, "link-home"));
    withIndex(guards.homeDir);
    expect(problem(join(base, "link-home"))).toContain("home folder");
    symlinkSync(ui, join(base, "link-ui"));
    expect(problem(join(base, "link-ui"))).toBe("");
    rmSync(join(ui, "index.html"));
    writeFileSync(join(base, "outside.html"), "x");
    symlinkSync(join(base, "outside.html"), join(ui, "index.html"));
    expect(problem(ui)).toBe("it has no readable index.html");
  });

  it("takes a new or empty folder for the start kit, nothing else", () => {
    const fresh = (dir: string): string => {
      const check = checkNewInterfaceFolder(dir, guards);
      return check.ok ? "" : check.problem;
    };
    mkdirSync(join(base, "empty"));
    expect(fresh(join(base, "empty"))).toBe("");
    expect(fresh(join(base, "new", "deeper"))).toBe("");
    expect(fresh(join(guards.homeDir, "kit"))).toBe("");
    expect(fresh(ui)).toBe("it is not empty");
    expect(fresh(join(ui, "index.html"))).toBe("it is not a folder");
    expect(fresh(join(ui, "index.html", "kit"))).toBe("a part of the path is not a folder");
    expect(fresh(parse(base).root)).toBe("it is the disk root");
    expect(fresh(guards.homeDir)).toContain("home folder");
    expect(fresh(join(guards.stateDir, "kit", "new"))).toContain("hub's own state");
    mkdirSync(join(base, "install2"));
    expect(
      checkNewInterfaceFolder(join(base, "install2"), {
        ...guards,
        installDir: join(base, "install2", "root"),
      }),
    ).toMatchObject({ ok: false, problem: expect.stringContaining("hub's install") });
  });

  posixOnly("symlinks need rights on Windows").it(
    "judges the kit's folder by its real path",
    () => {
      symlinkSync(guards.stateDir, join(base, "link-state"));
      symlinkSync(join(base, "gone"), join(base, "dangling"));
      expect(checkNewInterfaceFolder(join(base, "link-state", "kit"), guards)).toMatchObject({
        ok: false,
        problem: expect.stringContaining("hub's own state"),
      });
      expect(checkNewInterfaceFolder(join(base, "dangling"), guards)).toMatchObject({
        ok: false,
        problem: expect.stringContaining("link to nothing"),
      });
    },
  );

  it("gives out only regular files inside, none starting with a dot", () => {
    const check = checkInterfaceFolder(ui, guards);
    if (!check.ok) throw new Error(check.problem);
    mkdirSync(join(ui, "assets"));
    mkdirSync(join(ui, ".well-known"));
    writeFileSync(join(ui, "assets", "app.js"), "1");
    writeFileSync(join(ui, ".env"), "secret");
    writeFileSync(join(ui, ".well-known", "a.txt"), "secret");
    writeFileSync(join(base, "home", "secret.txt"), "secret");
    expect(interfaceFile(check.root, ["assets", "app.js"])).toBe(
      join(check.root, "assets", "app.js"),
    );
    for (const segments of [
      [],
      ["assets"],
      [".env"],
      [".well-known", "a.txt"],
      ["..", "secret.txt"],
      ["assets", "..", "..", "secret.txt"],
      ["nothing.js"],
    ]) {
      expect(interfaceFile(check.root, segments), segments.join("/")).toBeNull();
    }
  });

  posixOnly("symlinks need rights on Windows").it("follows no link out or to a dot file", () => {
    const check = checkInterfaceFolder(ui, guards);
    if (!check.ok) throw new Error(check.problem);
    writeFileSync(join(base, "secret.txt"), "secret");
    writeFileSync(join(ui, ".env"), "secret");
    writeFileSync(join(ui, "real.js"), "1");
    symlinkSync(join(base, "secret.txt"), join(ui, "out.txt"));
    symlinkSync(base, join(ui, "outdir"));
    symlinkSync(join(ui, ".env"), join(ui, "env.txt"));
    symlinkSync(join(ui, "real.js"), join(ui, "alias.js"));
    for (const segments of [["out.txt"], ["outdir", "secret.txt"], ["env.txt"]]) {
      expect(interfaceFile(check.root, segments), segments.join("/")).toBeNull();
    }
    expect(interfaceFile(check.root, ["alias.js"])).toBe(join(check.root, "real.js"));
  });

  it("calls a bundle's install root its install, and a checkout its root", () => {
    expect(
      installGuardsOf({ kind: "checkout", root: "/r", packagesDir: "/r/p", version: null }),
    ).toEqual({ installDir: "/r", installReplaced: false });
    expect(installGuardsOf({ kind: "bundle", installRoot: "/i" } as never)).toEqual({
      installDir: "/i",
      installReplaced: true,
    });
  });

  it("refuses a folder inside an install that updates replace", () => {
    guards = { ...guards, installReplaced: true };
    const inside = join(guards.installDir, "versions", "1.0.0", "interface-kit", "site");
    expect(problem(withIndex(inside))).toContain("every update replaces");
    expect(checkNewInterfaceFolder(join(guards.installDir, "mine"), guards)).toMatchObject({
      ok: false,
      problem: expect.stringContaining("every update replaces"),
    });
  });
});
