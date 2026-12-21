import { ErrorCodes, FolderListing } from "@agent-hub/contract";
import { describe, expect, it, vi } from "vitest";
import { type FolderDirent, type FolderProbe, listFolders } from "./folders.ts";

const dir = (name: string): FolderDirent => ({ name, isDirectory: true, isSymbolicLink: false });
const file = (name: string): FolderDirent => ({ name, isDirectory: false, isSymbolicLink: false });
const link = (name: string): FolderDirent => ({ name, isDirectory: false, isSymbolicLink: true });

interface Fake {
  /** Folders by real path. */
  tree: Record<string, FolderDirent[]>;
  /** Links and other path rewrites. */
  real?: Record<string, string>;
  /** Paths that exist but are files. */
  files?: string[];
  fail?: Record<string, string>;
}

function probeOf(fake: Fake): FolderProbe {
  const real = (p: string) => fake.real?.[p] ?? p;
  const err = (code: string) => Object.assign(new Error(code), { code });
  return {
    realpath: async (p) => {
      const code = fake.fail?.[p];
      if (code) throw err(code);
      const r = real(p);
      if (!(r in fake.tree) && !fake.files?.includes(r)) throw err("ENOENT");
      return r;
    },
    isDirectory: async (p) => {
      if (fake.files?.includes(p)) return false;
      if (!(p in fake.tree)) throw err("ENOENT");
      return true;
    },
    readdir: async (p) => {
      const code = fake.fail?.[`ls:${p}`];
      if (code) throw err(code);
      return fake.tree[p] ?? [];
    },
  };
}

const posix = (fake: Fake, projects: { rootPath: string; name: string }[] = []) => ({
  probe: probeOf(fake),
  homeDir: "/home/u",
  platform: "linux",
  projects,
});

describe("listFolders (FB-97)", () => {
  it("lists folders only, by natural case-insensitive name, links by their real path", async () => {
    const result = await listFolders(
      "/home/u/p",
      posix({
        tree: {
          "/home/u": [],
          "/home/u/p": [dir("b10"), dir("B2"), file("a.txt"), link("ln"), link("lf"), link("dead")],
          "/home/u/p/b10": [],
          "/home/u/p/B2": [],
          "/data/target": [],
        },
        real: { "/home/u/p/ln": "/data/target", "/home/u/p/lf": "/home/u/p/a.txt" },
        files: ["/home/u/p/a.txt"],
      }),
      false,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    FolderListing.parse(result.listing);
    expect(result.listing.folders.map((f) => [f.name, f.path])).toEqual([
      ["B2", "/home/u/p/B2"],
      ["b10", "/home/u/p/b10"],
      ["ln", "/data/target"],
    ]);
    expect(result.listing.crumbs).toEqual([
      { name: "/", path: "/" },
      { name: "home", path: "/home" },
      { name: "u", path: "/home/u" },
      { name: "p", path: "/home/u/p" },
    ]);
    expect(result.listing.parent).toBe("/home/u");
  });

  it("hides dot names unless asked", async () => {
    const fake = { tree: { "/home/u": [dir(".git"), dir("src")], "/x": [] } };
    const hidden = await listFolders("/home/u", posix(fake), false);
    const shown = await listFolders("/home/u", posix(fake), true);
    expect(hidden.ok && hidden.listing.folders.map((f) => f.name)).toEqual(["src"]);
    expect(shown.ok && shown.listing.folders.map((f) => f.name)).toEqual([".git", "src"]);
  });

  it("opens home without a path and accepts ~ and ~/x", async () => {
    const fake = { tree: { "/home/u": [dir("x")], "/home/u/x": [] } };
    for (const input of [undefined, "~", "~/x"]) {
      const result = await listFolders(input, posix(fake), false);
      expect(result.ok && result.listing.path, String(input)).toBe(
        input === "~/x" ? "/home/u/x" : "/home/u",
      );
    }
  });

  it("gives the same statuses as registration", async () => {
    const result = await listFolders(
      "/home/u",
      posix(
        {
          tree: {
            "/": [],
            "/home/u": [dir("shop"), dir("shop-app"), dir("mono"), dir("free"), dir("w")],
            "/home/u/shop": [],
            "/home/u/shop-app": [],
            "/home/u/mono": [],
            "/home/u/free": [],
            "/home/u/w": [],
          },
        },
        [
          { rootPath: "/home/u/shop", name: "Shop" },
          { rootPath: "/home/u/mono/pkg", name: "Pkg" },
        ],
      ),
      false,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.listing.status).toBe("home");
    expect(result.listing.folders.map((f) => [f.name, f.status, f.projectName])).toEqual([
      ["free", "ok", undefined],
      ["mono", "contains_project", undefined],
      ["shop", "project", "Shop"],
      ["shop-app", "ok", undefined],
      ["w", "ok", undefined],
    ]);
    const inside = await listFolders(
      "/home/u/shop",
      posix({ tree: { "/home/u": [], "/home/u/shop": [] } }, [
        { rootPath: "/home/u", name: "Whole" },
      ]),
      false,
    );
    expect(inside.ok && inside.listing.status).toBe("inside_project");
    const root = await listFolders("/", posix({ tree: { "/": [], "/home/u": [] } }), false);
    expect(root.ok && [root.listing.status, root.listing.parent]).toEqual(["root", null]);
  });

  it("sends at most 500 folders and says so", async () => {
    const names = Array.from({ length: 501 }, (_, i) => `d${String(i).padStart(3, "0")}`);
    const result = await listFolders(
      "/home/u",
      posix({ tree: { "/home/u": names.map(dir) } }),
      false,
    );
    expect(result.ok && [result.listing.folders.length, result.listing.truncated]).toEqual([
      500,
      true,
    ]);
    const exact = await listFolders(
      "/home/u",
      posix({ tree: { "/home/u": names.slice(0, 500).map(dir) } }),
      false,
    );
    expect(exact.ok && exact.listing.truncated).toBe(false);
  });

  it("answers by code: relative, missing, a file, unreadable", async () => {
    const deps = posix({
      tree: { "/home/u": [], "/locked": [], "/nolist": [] },
      files: ["/f"],
      fail: { "/locked": "EACCES", "ls:/nolist": "EPERM" },
    });
    const code = async (p: string) => {
      const r = await listFolders(p, deps, false);
      return r.ok ? "ok" : r.code;
    };
    expect(await code("rel/x")).toBe(ErrorCodes.badRequest);
    expect(await code("")).toBe(ErrorCodes.badRequest);
    expect(await code("/missing")).toBe(ErrorCodes.pathNotFound);
    expect(await code("/f")).toBe(ErrorCodes.pathNotDirectory);
    expect(await code("/locked")).toBe(ErrorCodes.pathNotReadable);
    expect(await code("/nolist")).toBe(ErrorCodes.pathNotReadable);
  });

  it("gives up after the limit and does not wait for the pending call", async () => {
    vi.useFakeTimers();
    try {
      const probe: FolderProbe = {
        realpath: async (p) => p,
        isDirectory: async () => true,
        readdir: () => new Promise(() => undefined),
      };
      const pending = listFolders(
        "/home/u",
        { probe, homeDir: "/home/u", platform: "linux", projects: [], listMs: 5_000 },
        false,
      );
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await pending).toEqual({ ok: false, code: ErrorCodes.pathNotReadable });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("listFolders on Windows (injected platform)", () => {
  const win = (fake: Fake, projects: { rootPath: string; name: string }[] = []) => ({
    probe: probeOf(fake),
    homeDir: "C:\\Users\\u",
    platform: "win32",
    projects,
  });

  it("lists the drives that exist, asked in parallel, a slow one dropped after 1 s", async () => {
    vi.useFakeTimers();
    try {
      const probe: FolderProbe = {
        realpath: async (p) => p,
        isDirectory: (p) =>
          p === "Z:\\"
            ? new Promise(() => undefined)
            : Promise.resolve(p === "C:\\" || p === "D:\\"),
        readdir: async () => [],
      };
      const pending = listFolders(
        "",
        { probe, homeDir: "C:\\Users\\u", platform: "win32", projects: [] },
        false,
      );
      await vi.advanceTimersByTimeAsync(1_000);
      const result = await pending;
      expect(result.ok && result.listing).toMatchObject({
        path: "",
        parent: null,
        crumbs: [{ name: "", path: "" }],
        folders: [
          { name: "C:", path: "C:\\", status: "root" },
          { name: "D:", path: "D:\\", status: "root" },
        ],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("builds paths, crumbs and parent from the drive and compares case-insensitively", async () => {
    const result = await listFolders(
      "C:\\Users\\u\\Dev",
      win(
        {
          tree: {
            "C:\\Users\\u\\Dev": [dir("Shop"), dir(".git")],
            "C:\\Users\\u\\Dev\\Shop": [],
          },
        },
        [{ rootPath: "c:\\users\\u\\dev\\shop", name: "Shop" }],
      ),
      false,
    );
    expect(result.ok && result.listing).toMatchObject({
      path: "C:\\Users\\u\\Dev",
      parent: "C:\\Users\\u",
      crumbs: [
        { name: "", path: "" },
        { name: "C:", path: "C:\\" },
        { name: "Users", path: "C:\\Users" },
        { name: "u", path: "C:\\Users\\u" },
        { name: "Dev", path: "C:\\Users\\u\\Dev" },
      ],
      folders: [
        { name: "Shop", path: "C:\\Users\\u\\Dev\\Shop", status: "project", projectName: "Shop" },
      ],
    });
  });

  it("a drive root is the root, its parent is the drive list; relative and UNC are 400", async () => {
    const deps = win({ tree: { "C:\\": [dir("Users")], "C:\\Users": [] } });
    const root = await listFolders("C:\\", deps, false);
    expect(root.ok && [root.listing.status, root.listing.parent]).toEqual(["root", ""]);
    for (const bad of ["Users\\x", "\\\\server\\share"]) {
      const r = await listFolders(bad, deps, false);
      expect(r.ok ? "ok" : r.code, bad).toBe(ErrorCodes.badRequest);
    }
  });

  it("a mapped network drive (its real path is not a drive path) is not readable", async () => {
    const deps = {
      probe: {
        realpath: async (p: string) => (p === "Z:\\data" ? "\\\\srv\\share\\data" : p),
        isDirectory: async () => true,
        readdir: async () => [],
      },
      homeDir: "C:\\Users\\u",
      platform: "win32",
      projects: [],
    };
    const r = await listFolders("Z:\\data", deps, false);
    expect(r.ok ? "ok" : r.code).toBe(ErrorCodes.pathNotReadable);
  });

  it("drops links and drives whose real path is a network path", async () => {
    const probe: FolderProbe = {
      realpath: async (p) =>
        p === "C:\\d\\net" || p === "Y:\\" ? "\\\\srv\\share" : p === "C:\\d\\ok" ? "D:\\ok" : p,
      isDirectory: async (p) => p !== "X:\\" && p !== "Z:\\",
      readdir: async () => [link("net"), link("ok")],
    };
    const base = { probe, homeDir: "C:\\Users\\u", platform: "win32", projects: [] };
    const r = await listFolders("C:\\d", base, false);
    expect(r.ok && r.listing.folders.map((f) => f.path)).toEqual(["D:\\ok"]);
    const drives = await listFolders("", base, false);
    expect(drives.ok && drives.listing.folders.map((f) => f.name)).toEqual(
      Array.from({ length: 23 }, (_, i) => `${String.fromCharCode(65 + i)}:`),
    );
  });
});

describe("a hung link", () => {
  it("is skipped after its own second, the folder is still listed", async () => {
    vi.useFakeTimers();
    try {
      const probe: FolderProbe = {
        realpath: (p) => (p.endsWith("hang") ? new Promise(() => undefined) : Promise.resolve(p)),
        isDirectory: async () => true,
        readdir: async () => [dir("a"), link("hang")],
      };
      const pending = listFolders(
        "/home/u",
        { probe, homeDir: "/home/u", platform: "linux", projects: [] },
        false,
      );
      await vi.advanceTimersByTimeAsync(1_000);
      const result = await pending;
      expect(result.ok && result.listing.folders.map((f) => f.name)).toEqual(["a"]);
    } finally {
      vi.useRealTimers();
    }
  });
});
