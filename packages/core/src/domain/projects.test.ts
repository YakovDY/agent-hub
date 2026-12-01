import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PALETTE } from "@agent-hub/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  defaultProjectName,
  expandUserPath,
  isColor,
  paletteIndexOf,
  pickPaletteIndex,
  resolveProjectRoot,
  rootConflict,
} from "./projects.ts";

/** agent-hub's own git-ignored `sandbox/`. */
const SANDBOX = fileURLToPath(new URL("../../../../sandbox/", import.meta.url));

describe("palette pick", () => {
  it("takes the first unused index, #E5484D for the first project", () => {
    expect(pickPaletteIndex(PALETTE.map(() => 0))).toBe(0);
    expect(PALETTE[pickPaletteIndex([])]).toBe("#E5484D");
    expect(pickPaletteIndex([1, 1, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0])).toBe(2);
    expect(pickPaletteIndex([2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])).toBe(1);
  });

  it("gives a 13th project the least-used colour with the lowest index", () => {
    expect(pickPaletteIndex(PALETTE.map(() => 1))).toBe(0);
    expect(pickPaletteIndex([2, 2, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2])).toBe(2);
    expect(pickPaletteIndex([3, 2, 2, 3, 3, 3, 3, 3, 3, 3, 3, 2])).toBe(1);
    expect(pickPaletteIndex([2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1])).toBe(11);
  });

  it("maps colours to palette indexes and checks the upper-case hex shape", () => {
    expect(paletteIndexOf("#E5484D")).toBe(0);
    expect(paletteIndexOf("#8B8D98")).toBe(11);
    expect(paletteIndexOf("#123456")).toBeNull();
    expect(isColor("#ABCDEF")).toBe(true);
    for (const bad of ["#abcdef", "#ABCDE", "ABCDEF", "#ABCDEFF", "#GGGGGG", "red", ""]) {
      expect(isColor(bad), bad).toBe(false);
    }
  });
});

describe("default name", () => {
  it("is the basename, cut to 64 characters without splitting a code point", () => {
    expect(defaultProjectName("/Users/me/Projects/shop")).toBe("shop");
    expect(defaultProjectName(`/x/${"a".repeat(80)}`)).toBe("a".repeat(64));
    const name = defaultProjectName(`/x/${"a".repeat(63)}😀b`);
    expect(name).toBe("a".repeat(63));
  });
});

describe("path rules", () => {
  let root: string;
  let home: string;
  beforeAll(() => {
    mkdirSync(SANDBOX, { recursive: true });
    root = mkdtempSync(join(SANDBOX, "domain-projects-"));
    home = join(root, "home");
    mkdirSync(join(home, "work", "shop", "api"), { recursive: true });
    writeFileSync(join(home, "notes.txt"), "x");
    symlinkSync(join(home, "work", "shop"), join(root, "link-to-shop"));
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("expands ~ and ~/ against the injected home only", () => {
    expect(expandUserPath("~", "/h")).toBe("/h");
    expect(expandUserPath("~/a/b", "/h")).toBe("/h/a/b");
    expect(expandUserPath("/abs", "/h")).toBe("/abs");
    expect(expandUserPath("~other/x", "/h")).toBe("~other/x");
  });

  it("resolves an absolute or ~-relative directory to its realpath", () => {
    const shop = resolveProjectRoot(join(home, "work", "shop"), home);
    expect(shop).toEqual({ ok: true, rootPath: expect.stringMatching(/\/work\/shop$/) });
    expect(resolveProjectRoot("~/work/shop", home)).toEqual(shop);
    expect(resolveProjectRoot(join(root, "link-to-shop"), home)).toEqual(shop);
    expect(resolveProjectRoot(`${join(home, "work")}/../work/shop/`, home)).toEqual(shop);
  });

  it("refuses missing paths, files, / and $HOME itself", () => {
    expect(resolveProjectRoot(join(home, "missing"), home)).toEqual({
      ok: false,
      code: "path_not_found",
    });
    expect(resolveProjectRoot(join(home, "notes.txt", "x"), home)).toEqual({
      ok: false,
      code: "path_not_found",
    });
    expect(resolveProjectRoot("relative/dir", home)).toEqual({
      ok: false,
      code: "path_not_found",
    });
    expect(resolveProjectRoot(join(home, "notes.txt"), home)).toEqual({
      ok: false,
      code: "path_not_directory",
    });
    expect(resolveProjectRoot("/", home)).toEqual({ ok: false, code: "path_forbidden" });
    expect(resolveProjectRoot("~", home)).toEqual({ ok: false, code: "path_forbidden" });
    expect(resolveProjectRoot(`${home}/`, home)).toEqual({ ok: false, code: "path_forbidden" });
  });

  it("finds the same root, a root inside and a root above", () => {
    const roots = ["/p/shop", "/p/blog"];
    expect(rootConflict("/p/shop", roots)).toBe("path_already_registered");
    expect(rootConflict("/p/shop/api", roots)).toBe("path_overlaps");
    expect(rootConflict("/p", roots)).toBe("path_overlaps");
    expect(rootConflict("/p/shop-2", roots)).toBeNull();
    expect(rootConflict("/p/sho", roots)).toBeNull();
    expect(rootConflict("/q", [])).toBeNull();
  });
});
