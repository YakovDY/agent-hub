import {
  chmodSync,
  constants,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WinAcl } from "./acl.ts";
import { createFileGuard, fileGuard } from "./fs.ts";

const code = (c: string) => Object.assign(new Error(c), { code: c });

function fakeHandle(dev: bigint, ino: bigint) {
  return {
    stat: vi.fn(async () => ({ dev, ino })),
    close: vi.fn(async () => undefined),
  };
}

describe("openConfined (injected)", () => {
  for (const platform of ["darwin", "linux"]) {
    it(`${platform}: ORs O_NOFOLLOW into the flags and never lstats`, async () => {
      const open = vi.fn(async () => fakeHandle(1n, 1n));
      const lstat = vi.fn();
      const g = createFileGuard({ platform, open: open as never, lstat: lstat as never });
      await g.openConfined("/p", constants.O_RDONLY, 0o600);
      expect(open).toHaveBeenCalledWith("/p", constants.O_RDONLY | constants.O_NOFOLLOW, 0o600);
      expect(lstat).not.toHaveBeenCalled();
    });
  }

  it("win32: regular file opens and identity matches", async () => {
    const h = fakeHandle(5n, 9n);
    const open = vi.fn(async () => h);
    const lstat = vi.fn(async () => ({ isSymbolicLink: () => false, dev: 5n, ino: 9n }));
    const g = createFileGuard({ platform: "win32", open: open as never, lstat: lstat as never });
    expect(await g.openConfined("C:\\f", constants.O_RDONLY)).toBe(h);
    expect(open).toHaveBeenCalledWith("C:\\f", constants.O_RDONLY, undefined);
  });

  it("win32: a symlink or junction is refused before open", async () => {
    const open = vi.fn();
    const lstat = vi.fn(async () => ({ isSymbolicLink: () => true, dev: 1n, ino: 1n }));
    const g = createFileGuard({ platform: "win32", open: open as never, lstat: lstat as never });
    await expect(g.openConfined("C:\\l", constants.O_RDONLY)).rejects.toMatchObject({
      code: "ELOOP",
    });
    expect(open).not.toHaveBeenCalled();
  });

  it("win32: a swap after lstat closes the handle and throws ELOOP", async () => {
    const h = fakeHandle(5n, 10n);
    const lstat = vi.fn(async () => ({ isSymbolicLink: () => false, dev: 5n, ino: 9n }));
    const g = createFileGuard({
      platform: "win32",
      open: (async () => h) as never,
      lstat: lstat as never,
    });
    await expect(g.openConfined("C:\\f", constants.O_RDONLY)).rejects.toMatchObject({
      code: "ELOOP",
    });
    expect(h.close).toHaveBeenCalled();
  });

  it("win32: ENOENT from lstat propagates and open is not called", async () => {
    const open = vi.fn();
    const g = createFileGuard({
      platform: "win32",
      open: open as never,
      lstat: (async () => {
        throw code("ENOENT");
      }) as never,
    });
    await expect(g.openConfined("C:\\x", constants.O_RDONLY)).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(open).not.toHaveBeenCalled();
  });

  it("win32: exclusive create opens directly with the mode, no lstat", async () => {
    const open = vi.fn(async () => fakeHandle(1n, 1n));
    const lstat = vi.fn();
    const g = createFileGuard({ platform: "win32", open: open as never, lstat: lstat as never });
    const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL;
    await g.openConfined("C:\\n", flags, 0o600);
    expect(open).toHaveBeenCalledWith("C:\\n", flags, 0o600);
    expect(lstat).not.toHaveBeenCalled();
  });
});

describe("modes (injected)", () => {
  it("POSIX: hasLooseMode, secureDir and secureFile apply 0700/0600", () => {
    for (const platform of ["darwin", "linux"]) {
      const chmod = vi.fn();
      const mkdir = vi.fn();
      const g = createFileGuard({ platform, chmodSync: chmod, mkdirSync: mkdir });
      expect(g.hasLooseMode(0o755)).toBe(true);
      expect(g.hasLooseMode(0o700)).toBe(false);
      g.secureDirSync("/d");
      g.secureFileSync("/f");
      expect(mkdir).toHaveBeenCalledWith("/d", { recursive: true, mode: 0o700 });
      expect(chmod).toHaveBeenCalledWith("/d", 0o700);
      expect(chmod).toHaveBeenCalledWith("/f", 0o600);
    }
  });

  it("win32: mkdir only, no chmod, never loose", async () => {
    const chmod = vi.fn();
    const mkdir = vi.fn();
    const acl = fakeAcl();
    const g = createFileGuard({ platform: "win32", chmodSync: chmod, mkdirSync: mkdir, acl });
    expect(g.hasLooseMode(0o777)).toBe(false);
    await g.secureDir("C:\\d");
    await g.secureFile("C:\\f");
    expect(mkdir).toHaveBeenCalledTimes(1);
    expect(chmod).not.toHaveBeenCalled();
  });
});

function fakeAcl(over: Partial<WinAcl> = {}): WinAcl & {
  apply: ReturnType<typeof vi.fn>;
  inspect: ReturnType<typeof vi.fn>;
} {
  return {
    userSid: () => "S-1-5-21-1-2-3-1001",
    apply: vi.fn(() => ({ ok: true })),
    inspect: vi.fn(() => ({ ok: true, protectedDacl: true })),
    ...over,
  } as never;
}

describe("win32 access lists (injected, FB-82 X10)", () => {
  const base = { platform: "win32", mkdirSync: vi.fn(), chmodSync: vi.fn() } as const;

  it("secureFile sets the list on the file; POSIX never calls the tool", () => {
    const acl = fakeAcl();
    createFileGuard({ ...base, acl }).secureFileSync("C:\\Users\\Ірина\\a b\\host.token");
    expect(acl.apply).toHaveBeenCalledWith("C:\\Users\\Ірина\\a b\\host.token", "file");
    const posix = fakeAcl();
    const chmod = vi.fn();
    const g = createFileGuard({
      platform: "linux",
      chmodSync: chmod,
      mkdirSync: vi.fn(),
      acl: posix,
    });
    g.secureFileSync("/f");
    g.secureDirSync("/d");
    expect(g.restrictAcl("/f", "file")).toEqual({ ok: true });
    expect(posix.apply).not.toHaveBeenCalled();
    expect(posix.inspect).not.toHaveBeenCalled();
    expect(chmod).toHaveBeenCalledWith("/f", 0o600);
  });

  it("secureDir leaves a list that names nobody else and repairs one that does", () => {
    const fine = fakeAcl();
    createFileGuard({ ...base, acl: fine }).secureDirSync("C:\\d");
    expect(fine.inspect).toHaveBeenCalledWith("C:\\d");
    expect(fine.apply).not.toHaveBeenCalled();
    const open = fakeAcl({
      inspect: vi.fn(() => ({ ok: false, reason: "open", foreign: ["Users"] })) as never,
    });
    createFileGuard({ ...base, acl: open }).secureDirSync("C:\\d");
    expect(open.apply).toHaveBeenCalledWith("C:\\d", "dir");
    const unreadable = fakeAcl({
      inspect: vi.fn(() => ({ ok: false, reason: "unreadable", detail: "x" })) as never,
    });
    createFileGuard({ ...base, acl: unreadable }).secureDirSync("C:\\d");
    expect(unreadable.apply).toHaveBeenCalledWith("C:\\d", "dir");
  });

  it("a failure never throws and is reported once per path, so a running core goes on", () => {
    const acl = fakeAcl({
      apply: vi.fn(() => ({ ok: false, reason: "icacls /grant exited 5" })) as never,
    });
    const seen: string[] = [];
    const g = createFileGuard({
      ...base,
      acl,
      onAclFailure: (path, reason) => seen.push(`${path}: ${reason}`),
    });
    expect(() => {
      g.secureFileSync("C:\\f");
      g.secureFileSync("C:\\f");
      g.secureFileSync("C:\\g");
    }).not.toThrow();
    expect(seen).toEqual(["C:\\f: icacls /grant exited 5", "C:\\g: icacls /grant exited 5"]);
    const loud = createFileGuard({
      ...base,
      acl,
      onAclFailure: () => {
        throw new Error("reporter broke");
      },
    });
    expect(() => loud.secureFileSync("C:\\h")).not.toThrow();
  });

  it("a tool that throws is a failure result too", () => {
    const acl = fakeAcl({
      apply: vi.fn(() => {
        throw new Error("spawn EPERM");
      }) as never,
    });
    expect(createFileGuard({ ...base, acl }).restrictAcl("C:\\f", "file")).toEqual({
      ok: false,
      reason: "spawn EPERM",
    });
  });

  it("restrictAcl returns the failure for the installer", () => {
    const acl = fakeAcl({ apply: vi.fn(() => ({ ok: false, reason: "no SID" })) as never });
    expect(createFileGuard({ ...base, acl }).restrictAcl("C:\\d", "dir")).toEqual({
      ok: false,
      reason: "no SID",
    });
  });
});

describe("renameReplace and fsyncDir (injected)", () => {
  it("win32: retries EBUSY twice then succeeds after 3 attempts", () => {
    const rename = vi
      .fn()
      .mockImplementationOnce(() => {
        throw code("EBUSY");
      })
      .mockImplementationOnce(() => {
        throw code("EBUSY");
      })
      .mockImplementation(() => undefined);
    const sleep = vi.fn();
    const g = createFileGuard({ platform: "win32", renameSync: rename, sleepSync: sleep });
    g.renameReplace("a", "b");
    expect(rename).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls).toEqual([[10], [20]]);
  });

  it("win32: throws the last error after 5 attempts", () => {
    const rename = vi.fn(() => {
      throw code("EPERM");
    });
    const sleep = vi.fn();
    const g = createFileGuard({ platform: "win32", renameSync: rename, sleepSync: sleep });
    expect(() => g.renameReplace("a", "b")).toThrow("EPERM");
    expect(rename).toHaveBeenCalledTimes(5);
    expect(sleep.mock.calls).toEqual([[10], [20], [40], [80]]);
  });

  it("win32: a non-retry error is thrown at once", () => {
    const rename = vi.fn(() => {
      throw code("ENOENT");
    });
    const g = createFileGuard({ platform: "win32", renameSync: rename, sleepSync: vi.fn() });
    expect(() => g.renameReplace("a", "b")).toThrow("ENOENT");
    expect(rename).toHaveBeenCalledTimes(1);
  });

  it("POSIX: no retry on EBUSY", () => {
    const rename = vi.fn(() => {
      throw code("EBUSY");
    });
    const g = createFileGuard({ platform: "linux", renameSync: rename });
    expect(() => g.renameReplace("a", "b")).toThrow("EBUSY");
    expect(rename).toHaveBeenCalledTimes(1);
  });

  it("fsyncDir: POSIX syncs best effort, win32 does nothing", () => {
    const openSync = vi.fn(() => 7);
    const fsync = vi.fn();
    const close = vi.fn();
    const posix = createFileGuard({
      platform: "darwin",
      openSync,
      fsyncSync: fsync,
      closeSync: close,
    });
    posix.fsyncDir("/d");
    expect(fsync).toHaveBeenCalledWith(7);
    expect(close).toHaveBeenCalledWith(7);
    const failing = createFileGuard({
      platform: "linux",
      openSync: () => {
        throw code("EISDIR");
      },
    });
    expect(() => failing.fsyncDir("/d")).not.toThrow();
    openSync.mockClear();
    createFileGuard({ platform: "win32", openSync }).fsyncDir("C:\\d");
    expect(openSync).not.toHaveBeenCalled();
  });
});

describe("real file system", () => {
  const dirs: string[] = [];
  const tmp = () => {
    const d = mkdtempSync(join(tmpdir(), "fileguard-"));
    dirs.push(d);
    return d;
  };
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it.runIf(process.platform !== "win32")("refuses a final symlink with ELOOP", async () => {
    const d = tmp();
    writeFileSync(join(d, "real"), "x");
    symlinkSync(join(d, "real"), join(d, "link"));
    await expect(fileGuard.openConfined(join(d, "link"), constants.O_RDONLY)).rejects.toMatchObject(
      { code: "ELOOP" },
    );
    const h = await fileGuard.openConfined(join(d, "real"), constants.O_RDONLY);
    await h.close();
  });

  it.runIf(process.platform !== "win32")("applies 0700 and 0600", () => {
    const d = tmp();
    const dir = join(d, "a", "b");
    fileGuard.secureDirSync(dir);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    const f = join(d, "f");
    writeFileSync(f, "x");
    chmodSync(f, 0o644);
    fileGuard.secureFileSync(f);
    expect(statSync(f).mode & 0o777).toBe(0o600);
    mkdirSync(join(d, "loose"), { mode: 0o755 });
    chmodSync(join(d, "loose"), 0o755);
    expect(fileGuard.hasLooseMode(statSync(join(d, "loose")).mode)).toBe(true);
  });

  it("writeAtomic replaces content and sets the mode", () => {
    const d = tmp();
    const f = join(d, "f");
    writeFileSync(f, "old");
    fileGuard.writeAtomic(f, Buffer.from("new"), 0o600);
    expect(readFileSync(f, "utf8")).toBe("new");
    if (process.platform !== "win32") expect(statSync(f).mode & 0o777).toBe(0o600);
  });
});

describe("secrets get their own list before they hold the secret (injected)", () => {
  function log() {
    const events: string[] = [];
    let n = 10;
    const deps = {
      openSync: vi.fn((path: string, flags: string) => {
        events.push(
          `open ${flags} ${path
            .split(/[\\/]/)
            .pop()
            ?.replace(/\.agent-hub-.*/, "")
            .replace(/^\.+/, "")}`,
        );
        n += 1;
        return n;
      }),
      writeSync: vi.fn((_fd: number, buffer: Buffer, offset: number) => {
        events.push("write");
        return buffer.length - offset;
      }),
      fsyncSync: vi.fn(() => events.push("fsync")),
      closeSync: vi.fn(() => events.push("close")),
      renameSync: vi.fn(() => events.push("rename")),
      rmSync: vi.fn(() => events.push("rm")),
      chmodSync: vi.fn((_p: string, mode: number) => events.push(`chmod ${mode.toString(8)}`)),
    };
    return { events, deps };
  }
  const aclLog = (events: string[], ok = true) =>
    fakeAcl({
      apply: vi.fn((_path: string, kind: string) => {
        events.push(`acl ${kind}`);
        return ok ? { ok: true } : { ok: false, reason: "no SID" };
      }) as never,
    });

  it("win32 writeAtomic: empty file, its list, then the bytes", () => {
    const { events, deps } = log();
    const g = createFileGuard({ platform: "win32", ...deps, acl: aclLog(events) });
    g.writeAtomic("C:\\d\\host.token", Buffer.from("secret"), 0o600);
    expect(events.slice(0, 7)).toEqual([
      "open wx host.token",
      "close",
      "acl file",
      "open r+ host.token",
      "write",
      "fsync",
      "close",
    ]);
    expect(events).toContain("rename");
  });

  it("win32 writeAtomic: a list that cannot be set throws and the secret is never written", () => {
    const { events, deps } = log();
    const g = createFileGuard({ platform: "win32", ...deps, acl: aclLog(events, false) });
    expect(() => g.writeAtomic("C:\\d\\host.token", Buffer.from("secret"), 0o600)).toThrow(
      /could not make C:\\d\\host.token private: no SID/,
    );
    expect(events).not.toContain("write");
    expect(events).not.toContain("rename");
    expect(events).toContain("rm");
  });

  it("win32 writeAtomic: a mode with group or other bits takes the old path (no list)", () => {
    const { events, deps } = log();
    const acl = aclLog(events);
    createFileGuard({ platform: "win32", ...deps, acl }).writeAtomic(
      "C:\\d\\f",
      Buffer.from("x"),
      0o644,
    );
    expect(events[0]).toBe("open wx f");
    expect(events).not.toContain("acl file");
  });

  it("POSIX writeAtomic keeps its order exactly: one exclusive open with the mode, write, chmod, rename", () => {
    const { events, deps } = log();
    const acl = aclLog(events);
    for (const platform of ["darwin", "linux"]) {
      events.length = 0;
      createFileGuard({ platform, ...deps, acl }).writeAtomic(
        "/d/host.token",
        Buffer.from("s"),
        0o600,
      );
      expect(events.slice(0, 7), platform).toEqual([
        "open wx host.token",
        "write",
        "fsync",
        "close",
        "chmod 600",
        "rename",
        "open r d",
      ]);
    }
    expect(acl.apply).not.toHaveBeenCalled();
  });

  it("prepareSecretSync: win32 creates it empty and sets its list, or throws and removes it; POSIX does nothing", () => {
    const { events, deps } = log();
    createFileGuard({ platform: "win32", ...deps, acl: aclLog(events) }).prepareSecretSync(
      "C:\\d\\t.tmp",
    );
    expect(events).toEqual(["open w t.tmp", "close", "acl file"]);
    const failed = log();
    expect(() =>
      createFileGuard({
        platform: "win32",
        ...failed.deps,
        acl: aclLog(failed.events, false),
      }).prepareSecretSync("C:\\d\\t.tmp"),
    ).toThrow(/private: no SID/);
    expect(failed.events).toContain("rm");
    const posix = log();
    createFileGuard({
      platform: "linux",
      ...posix.deps,
      acl: aclLog(posix.events),
    }).prepareSecretSync("/d/t.tmp");
    expect(posix.events).toEqual([]);
  });
});
