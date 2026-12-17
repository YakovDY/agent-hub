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
    const g = createFileGuard({ platform: "win32", chmodSync: chmod, mkdirSync: mkdir });
    expect(g.hasLooseMode(0o777)).toBe(false);
    await g.secureDir("C:\\d");
    await g.secureFile("C:\\f");
    expect(mkdir).toHaveBeenCalledTimes(1);
    expect(chmod).not.toHaveBeenCalled();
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
