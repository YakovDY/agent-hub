import { describe, expect, it } from "vitest";
import {
  findTailscale,
  inWsl,
  isWindowsHostCli,
  TAILSCALE_MAC_APP,
  TAILSCALE_WSL_WINDOWS_CLI,
  tailscaleEnv,
} from "./tailscale.ts";

/** A file system of known paths: `exec` for POSIX X_OK, the same set for win32 `isFile`. */
function files(...known: string[]) {
  const set = new Set(known);
  return { isExecutable: (p: string) => set.has(p), isFile: (p: string) => set.has(p) };
}

describe("macOS", () => {
  it("PATH first, then the Standalone app's CLI", () => {
    const env = { PATH: "/opt/homebrew/bin:/usr/bin" };
    expect(
      findTailscale({
        platform: "darwin",
        env,
        ...files("/opt/homebrew/bin/tailscale", TAILSCALE_MAC_APP),
      }),
    ).toBe("/opt/homebrew/bin/tailscale");
    expect(findTailscale({ platform: "darwin", env, ...files(TAILSCALE_MAC_APP) })).toBe(
      TAILSCALE_MAC_APP,
    );
    expect(findTailscale({ platform: "darwin", env, ...files() })).toBeNull();
    expect(findTailscale({ platform: "darwin", env, appPath: "/x/ts", ...files("/x/ts") })).toBe(
      "/x/ts",
    );
  });

  it("the CLI skips relative PATH entries; the core's lookup (absoluteOnly false) does not", () => {
    const env = { PATH: "bin:/usr/bin" };
    const known = files("bin/tailscale");
    expect(findTailscale({ platform: "darwin", env, ...known })).toBeNull();
    expect(findTailscale({ platform: "darwin", env, ...known, absoluteOnly: false })).toBe(
      "bin/tailscale",
    );
  });
});

describe("Linux", () => {
  const env = { PATH: "/usr/local/bin:/usr/bin" };
  it("PATH, then the package folders; no macOS app path", () => {
    expect(findTailscale({ platform: "linux", env, ...files("/usr/bin/tailscale") })).toBe(
      "/usr/bin/tailscale",
    );
    expect(
      findTailscale({
        platform: "linux",
        env: { PATH: "/nowhere" },
        ...files("/usr/sbin/tailscale"),
      }),
    ).toBe("/usr/sbin/tailscale");
    expect(findTailscale({ platform: "linux", env, ...files(TAILSCALE_MAC_APP) })).toBeNull();
  });

  it("WSL: the distro's own CLI wins; else the Windows host's tailscale.exe through interop", () => {
    const release = () => "5.15.167.4-microsoft-standard-WSL2";
    const windowsPath = { PATH: "/usr/bin:/mnt/c/Program Files/Tailscale" };
    expect(
      findTailscale({
        platform: "linux",
        env: windowsPath,
        release,
        ...files("/usr/bin/tailscale", TAILSCALE_WSL_WINDOWS_CLI),
      }),
    ).toBe("/usr/bin/tailscale");
    expect(
      findTailscale({
        platform: "linux",
        env: windowsPath,
        release,
        ...files("/mnt/c/Program Files/Tailscale/tailscale.exe"),
      }),
    ).toBe("/mnt/c/Program Files/Tailscale/tailscale.exe");
    expect(
      findTailscale({
        platform: "linux",
        env: { PATH: "/usr/bin" },
        release,
        ...files(TAILSCALE_WSL_WINDOWS_CLI),
      }),
    ).toBe(TAILSCALE_WSL_WINDOWS_CLI);
    // Not WSL: the Windows path is never tried.
    expect(
      findTailscale({
        platform: "linux",
        env,
        release: () => "6.1.0",
        ...files(TAILSCALE_WSL_WINDOWS_CLI),
      }),
    ).toBeNull();
  });

  it("inWsl and isWindowsHostCli", () => {
    expect(inWsl({ platform: "linux", release: () => "5.15-Microsoft-standard" })).toBe(true);
    expect(inWsl({ platform: "darwin", release: () => "microsoft" })).toBe(false);
    expect(isWindowsHostCli("/mnt/c/Program Files/Tailscale/tailscale.exe")).toBe(true);
    expect(isWindowsHostCli("/usr/bin/tailscale")).toBe(false);
  });
});

describe("Windows", () => {
  it("PATH with PATHEXT, in any key case", () => {
    const env = { Path: "C:\\Tools;C:\\Program Files\\Tailscale", PATHEXT: ".COM;.EXE;.BAT;.CMD" };
    expect(
      findTailscale({
        platform: "win32",
        env,
        ...files("C:\\Program Files\\Tailscale\\tailscale.exe"),
      }),
    ).toBe("C:\\Program Files\\Tailscale\\tailscale.exe");
  });

  it("the installer's folder when PATH has none; ProgramFiles may be on another drive", () => {
    expect(
      findTailscale({
        platform: "win32",
        env: { Path: "C:\\Tools" },
        ...files("C:\\Program Files\\Tailscale\\tailscale.exe"),
      }),
    ).toBe("C:\\Program Files\\Tailscale\\tailscale.exe");
    expect(
      findTailscale({
        platform: "win32",
        env: { Path: "", ProgramFiles: "D:\\Програми" },
        ...files("D:\\Програми\\Tailscale\\tailscale.exe"),
      }),
    ).toBe("D:\\Програми\\Tailscale\\tailscale.exe");
  });

  it("a relative PATH entry is never searched (unless the core's lookup asks for it)", () => {
    const env = { Path: "bin;tools\\x", PATHEXT: ".exe" };
    const known = files("bin\\tailscale.exe");
    expect(findTailscale({ platform: "win32", env, ...known })).toBeNull();
    expect(findTailscale({ platform: "win32", env, ...known, absoluteOnly: false })).toBe(
      "bin\\tailscale.exe",
    );
  });

  it("only a real .exe: a .cmd shim that cannot be unwrapped is no CLI; one that unwraps gives its exe", () => {
    const env = { Path: "C:\\Tools", PATHEXT: ".cmd;.exe" };
    expect(
      findTailscale({ platform: "win32", env, ...files("C:\\Tools\\tailscale.cmd") }),
    ).toBeNull();
    expect(
      findTailscale({
        platform: "win32",
        env: { Path: "C:\\Tools", PATHEXT: ".cmd" },
        ...files("C:\\Tools\\tailscale.bat", "C:\\Tools\\tailscale.cmd"),
      }),
    ).toBeNull();
  });

  it("a .com or .bat hit is no CLI either", () => {
    const env = { Path: "C:\\Tools", PATHEXT: ".com;.bat;.exe" };
    expect(
      findTailscale({ platform: "win32", env, ...files("C:\\Tools\\tailscale.com") }),
    ).toBeNull();
    expect(findTailscale({ platform: "win32", env, ...files("C:\\Tools\\tailscale.exe") })).toBe(
      "C:\\Tools\\tailscale.exe",
    );
  });

  it("none: null; a folder named tailscale.exe is not a CLI", () => {
    expect(findTailscale({ platform: "win32", env: { Path: "C:\\Tools" }, ...files() })).toBeNull();
  });
});

describe("tailscaleEnv", () => {
  it("makes the macOS app's binary answer as the CLI and keeps the rest", () => {
    expect(tailscaleEnv({ HOME: "/h", PATH: "/p" })).toEqual({
      HOME: "/h",
      PATH: "/p",
      TAILSCALE_BE_CLI: "1",
    });
  });
});
