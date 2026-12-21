import { describe, expect, it } from "vitest";
import { browserStartPath, checkProjectPath, cleanPath, pathFormKey } from "./project-path.ts";

const reason = (os: Parameters<typeof checkProjectPath>[0], text: string) => {
  const r = checkProjectPath(os, text);
  return r.ok ? null : r;
};

describe("cleanPath", () => {
  it("drops spaces and the quotes of a path copied as path", () => {
    expect(cleanPath('  "/Users/me/My Project"  ')).toBe("/Users/me/My Project");
    expect(cleanPath("'C:\\Work' ")).toBe("C:\\Work");
  });
});

describe("checkProjectPath", () => {
  it("takes a full path of the core's own kind, cleaned", () => {
    expect(checkProjectPath("macos", ' "/Users/me/p" ')).toEqual({ ok: true, path: "/Users/me/p" });
    expect(checkProjectPath("linux", "~/projects/p")).toEqual({ ok: true, path: "~/projects/p" });
    expect(checkProjectPath("windows", "C:\\Projects\\p")).toEqual({
      ok: true,
      path: "C:\\Projects\\p",
    });
    expect(checkProjectPath(null, "C:\\p").ok).toBe(true);
  });

  it("asks for a full path when empty or relative, on every OS", () => {
    for (const os of ["macos", "linux", "wsl", "windows", null] as const) {
      expect(reason(os, "  ")?.reason).toBe("projects.pathEmpty");
      expect(reason(os, "my/project")?.reason).toBe("projects.pathRelative");
    }
  });

  it("turns a WSL network path into a Linux path (wsl and linux)", () => {
    for (const os of ["wsl", "linux"] as const) {
      expect(reason(os, "\\\\wsl$\\Ubuntu\\home\\me\\p")?.suggestion?.path).toBe("/home/me/p");
      expect(reason(os, "//wsl.localhost/Ubuntu/home/me/p")?.suggestion?.path).toBe("/home/me/p");
    }
  });

  it("turns \\home\\... into /home/...", () => {
    expect(reason("wsl", "\\home\\me\\p")?.suggestion?.path).toBe("/home/me/p");
    expect(reason("wsl", "home\\me\\p")?.suggestion?.path).toBe("/home/me/p");
  });

  it("maps a drive path to /mnt on WSL, with the slower-work note; not on Linux", () => {
    const r = reason("wsl", "C:\\Work\\p");
    expect(r?.suggestion).toEqual({ path: "/mnt/c/Work/p", note: "projects.pathMntSlower" });
    expect(reason("linux", "C:\\Work\\p")?.suggestion).toBeUndefined();
  });

  it("tells a Windows core that a Linux or WSL folder needs the hub inside WSL", () => {
    expect(reason("windows", "/home/me/p")?.reason).toBe("projects.pathWslOnWindows");
    expect(reason("windows", "\\\\wsl$\\Ubuntu\\home")?.reason).toBe("projects.pathWslOnWindows");
    expect(reason("windows", "\\\\server\\share\\p")?.reason).toBe("projects.pathUncOnWindows");
  });

  it("tells a macOS core that a Windows path is one", () => {
    expect(reason("macos", "C:\\p")?.reason).toBe("projects.pathWindowsOnMacos");
    expect(reason("macos", "\\\\server\\share")?.reason).toBe("projects.pathWindowsOnMacos");
  });
});

describe("path details", () => {
  it("does not take a bare drive letter, a ~\\ path off Windows, or //x as a network path off Windows", () => {
    expect(reason("windows", "C:")?.reason).toBe("projects.pathRelative");
    expect(reason("linux", "~\\x")?.reason).toBe("projects.pathRelative");
    expect(checkProjectPath("windows", "~\\x").ok).toBe(true);
    expect(checkProjectPath("macos", "//home/x").ok).toBe(true);
    expect(reason("macos", "\\\\srv\\x")?.reason).toBe("projects.pathWindowsOnMacos");
  });
});

describe("pathFormKey and browserStartPath", () => {
  it("has a form line per known OS and none without one", () => {
    expect(pathFormKey("wsl")).toBe("projects.pathForm.wsl");
    expect(pathFormKey(null)).toBeNull();
  });

  it("starts the browser at a typed full path, else at home", () => {
    expect(browserStartPath("macos", " /Users/me/p ")).toBe("/Users/me/p");
    expect(browserStartPath("macos", "~/p")).toBe("~/p");
    expect(browserStartPath("macos", "relative")).toBeUndefined();
    expect(browserStartPath("macos", "")).toBeUndefined();
  });
});
