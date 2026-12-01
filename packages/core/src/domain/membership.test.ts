import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isUnder, Membership } from "./membership.ts";

const ROOTS = [
  { projectId: "prj_A", rootPath: "/w/a" },
  { projectId: "prj_B", rootPath: "/w/b" },
];

describe("membership", () => {
  const identity = () => new Membership({ realpath: (path) => path });

  it("admits a cwd equal to a root with an empty relativeCwd", () => {
    expect(identity().admit("/w/a", ROOTS)).toEqual({
      projectId: "prj_A",
      cwd: "/w/a",
      relativeCwd: "",
    });
  });

  it("admits a subfolder with its relative path", () => {
    expect(identity().admit("/w/b/src/x", ROOTS)).toEqual({
      projectId: "prj_B",
      cwd: "/w/b/src/x",
      relativeCwd: "src/x",
    });
  });

  it("refuses a cwd under no root, a sibling sharing the prefix, a parent, and no roots", () => {
    const membership = identity();
    expect(membership.admit("/elsewhere", ROOTS)).toBeNull();
    expect(membership.admit("/w/ab", ROOTS)).toBeNull();
    expect(membership.admit("/w", ROOTS)).toBeNull();
    expect(membership.admit("/w/a", [])).toBeNull();
  });

  it("refuses a cwd under two roots (roots never nest; defensive)", () => {
    const nested = [...ROOTS, { projectId: "prj_C", rootPath: "/w/a/inner" }];
    expect(identity().admit("/w/a/inner/x", nested)).toBeNull();
  });

  it("isUnder compares path segments", () => {
    expect(isUnder("/w/a", "/w/a")).toBe(true);
    expect(isUnder("/w/a/b", "/w/a")).toBe(true);
    expect(isUnder("/w/ab", "/w/a")).toBe(false);
  });

  it("caches realpath per string, bounded, and does not cache failures", () => {
    const calls: string[] = [];
    const membership = new Membership({
      realpath: (path) => {
        calls.push(path);
        if (path.startsWith("/gone")) throw new Error("ENOENT");
        return path.replace("/link", "/w/a");
      },
      maxCache: 2,
    });
    expect(membership.admit("/link/x", ROOTS)?.relativeCwd).toBe("x");
    membership.admit("/link/x", ROOTS);
    expect(calls).toEqual(["/link/x"]);
    membership.admit("/gone/x", ROOTS);
    membership.admit("/gone/x", ROOTS);
    expect(calls.filter((c) => c === "/gone/x")).toHaveLength(2);
    membership.admit("/w/a/1", ROOTS);
    membership.admit("/w/a/2", ROOTS);
    expect(membership.cacheSize).toBe(2);
  });

  describe("on the filesystem", () => {
    let dir: string | null = null;
    afterEach(() => {
      if (dir) rmSync(dir, { recursive: true, force: true });
      dir = null;
    });

    it("resolves a symlinked cwd to the root's realpath", () => {
      dir = realpathSync(mkdtempSync(join(tmpdir(), "ah-member-")));
      const root = join(dir, "proj");
      mkdirSync(join(root, "src"), { recursive: true });
      symlinkSync(join(root, "src"), join(dir, "alias"));
      const admitted = new Membership().admit(join(dir, "alias"), [
        { projectId: "prj_P", rootPath: root },
      ]);
      expect(admitted).toEqual({ projectId: "prj_P", cwd: join(root, "src"), relativeCwd: "src" });
    });
  });
});
