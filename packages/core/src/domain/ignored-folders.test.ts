import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openStore } from "../store/db.ts";
import { getProject, insertProject, listProjects, updateProject } from "../store/projects.ts";
import { isInIgnoredFolder, Membership } from "./membership.ts";
import { normalizeIgnoredFolder, normalizeIgnoredFolders } from "./projects.ts";

describe("normalizeIgnoredFolder(s)", () => {
  it("cleans separators, dots and whitespace", () => {
    expect(normalizeIgnoredFolder("  ./sandbox/ ")).toBe("sandbox");
    expect(normalizeIgnoredFolder("a//b/./c/")).toBe("a/b/c");
    expect(normalizeIgnoredFolder("a\\b")).toBe("a/b");
  });
  it("rejects empty, absolute, home, parent and NUL entries", () => {
    for (const bad of ["", " ", ".", "./", "/x", "~/x", "C:\\x", "..", "a/../b", "a\0b"]) {
      expect(normalizeIgnoredFolder(bad), JSON.stringify(bad)).toBeNull();
    }
  });
  it("dedupes keeping order, and bounds the count and the length", () => {
    expect(normalizeIgnoredFolders(["b", "a", "./b"])).toEqual(["b", "a"]);
    expect(normalizeIgnoredFolders(Array.from({ length: 32 }, (_, i) => `d${i}`))).toHaveLength(32);
    expect(normalizeIgnoredFolders(Array.from({ length: 33 }, (_, i) => `d${i}`))).toBeNull();
    expect(normalizeIgnoredFolders(["x".repeat(257)])).toBeNull();
    expect(normalizeIgnoredFolders(["ok", "../no"])).toBeNull();
  });
});

describe("ignored folders in membership", () => {
  const roots = [{ projectId: "prj_A", rootPath: "/w/a", ignoredFolders: ["sandbox"] }];
  const membership = new Membership({ realpath: (path) => path });
  it("refuses a cwd in or under an ignored folder", () => {
    expect(membership.admit("/w/a/sandbox", roots)).toBeNull();
    expect(membership.admit("/w/a/sandbox/run/1", roots)).toBeNull();
  });
  it("admits the root, siblings and prefix lookalikes", () => {
    for (const cwd of ["/w/a", "/w/a/src", "/w/a/sandbox2", "/w/a/x/sandbox"]) {
      expect(membership.admit(cwd, roots)?.projectId, cwd).toBe("prj_A");
    }
  });
  it("admits an ignored folder for a session the hub launched (honorIgnored false)", () => {
    expect(membership.admit("/w/a/sandbox/x", roots, false)).toMatchObject({
      relativeCwd: "sandbox/x",
    });
  });
  it("isInIgnoredFolder accepts glob entries (FB-66)", () => {
    expect(isInIgnoredFolder(".claude/worktrees/fb/sandbox/e2e", ["**/sandbox"])).toBe(true);
    expect(isInIgnoredFolder(".claude/worktrees/fb/sandbox", [".claude/worktrees/*/sandbox"])).toBe(
      true,
    );
    expect(isInIgnoredFolder("sandbox2", ["**/sandbox"])).toBe(false);
  });
  it("isInIgnoredFolder never matches the root", () => {
    expect(isInIgnoredFolder("", ["sandbox"])).toBe(false);
  });
});

describe("project settings in the store (migration 0020)", () => {
  it("defaults, round-trips and tolerates a damaged list", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hub-fb50-"));
    try {
      mkdirSync(join(dir, "backups"));
      const db = await openStore({ path: join(dir, "hub.db"), backupDir: join(dir, "backups") });
      const base = {
        id: "prj_a",
        root: { kind: "local" as const, path: "/a" },
        name: "a",
        color: "#E5484D",
        paletteIndex: 0,
        createdAt: 1,
        updatedAt: 1,
      };
      insertProject(db, base);
      expect(getProject(db, "prj_a")).toMatchObject({
        ignoredFolders: [],
        sleepSweepMs: 86_400_000,
        groupAsleep: true,
      });
      updateProject(db, {
        ...base,
        ignoredFolders: ["sandbox", "e2e/runs"],
        sleepSweepMs: null,
        groupAsleep: false,
      });
      expect(listProjects(db)[0]).toMatchObject({
        ignoredFolders: ["sandbox", "e2e/runs"],
        sleepSweepMs: null,
        groupAsleep: false,
      });
      db.prepare("UPDATE projects SET ignored_folders = 'not json'").run();
      expect(getProject(db, "prj_a")?.ignoredFolders).toEqual([]);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
