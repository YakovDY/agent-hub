/** FB-102: shortcuts follow the device's keyboard; the Mac symbols live in `keyboard.ts` only. */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { opensModelPicker, platformName, shortcutText } from "./keyboard.ts";

const at = (platform: string, phone = false) => ({ platform, phone });

describe("shortcutText", () => {
  it("writes Mac keys on macOS and iPadOS", () => {
    for (const platform of ["macos", "macintel", "ipad"]) {
      expect(shortcutText("submit", at(platform))).toBe("⌘↵");
      expect(shortcutText("model", at(platform))).toBe("⌥M");
    }
  });

  it("writes Ctrl and Alt elsewhere, also when the system is unknown", () => {
    for (const platform of ["windows", "win32", "linux x86_64", ""]) {
      expect(shortcutText("submit", at(platform))).toBe("Ctrl+Enter");
      expect(shortcutText("model", at(platform))).toBe("Alt+M");
    }
  });

  it("writes none on a phone", () => {
    expect(shortcutText("submit", at("iphone", true))).toBeNull();
    expect(shortcutText("model", at("android", true))).toBeNull();
  });

  it("reads userAgentData first, then navigator.platform", () => {
    expect(platformName({ userAgentData: { platform: "Windows" }, platform: "MacIntel" })).toBe(
      "windows",
    );
    expect(platformName({ platform: "MacIntel" })).toBe("macintel");
    expect(platformName({})).toBe("");
  });
});

describe("opensModelPicker", () => {
  const alt = { altKey: true, ctrlKey: false, metaKey: false, code: "KeyM" };

  it("takes Alt / ⌥ with the physical M", () => {
    expect(opensModelPicker(alt)).toBe(true);
    expect(opensModelPicker({ ...alt, code: "KeyN" })).toBe(false);
    expect(opensModelPicker({ ...alt, altKey: false })).toBe(false);
  });

  it("does not take AltGr (Ctrl+Alt) or ⌘", () => {
    expect(opensModelPicker({ ...alt, ctrlKey: true })).toBe(false);
    expect(opensModelPicker({ ...alt, metaKey: true })).toBe(false);
  });
});

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

describe("Mac key symbols", () => {
  it("appear in no text outside keyboard.ts", () => {
    const found = sourceFiles(import.meta.dirname)
      .filter((path) => relative(import.meta.dirname, path) !== "keyboard.ts")
      .flatMap((path) =>
        readFileSync(path, "utf8")
          // Comments may name the keys; line numbers are kept.
          .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ""))
          .replace(/(^|\s)\/\/.*$/gm, "$1")
          .split("\n")
          .flatMap((line, index) =>
            /[⌘⌥]/.test(line) ? [`${relative(import.meta.dirname, path)}:${index + 1}`] : [],
          ),
      );
    expect(found).toEqual([]);
  });
});
