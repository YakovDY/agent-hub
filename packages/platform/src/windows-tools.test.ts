/** Every Windows system tool is started by its full path (`system32` in `os.ts`). */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { system32 } from "./os.ts";

const PACKAGES = join(dirname(fileURLToPath(import.meta.url)), "../..");

const TOOLS =
  "whoami|schtasks|powershell|pwsh|taskkill|tasklist|netstat|icacls|rundll32|conhost|wsl|cmd|explorer|where|wmic|reg|sc|findstr";
/** A string that is nothing but a tool's `.exe`, or a tool's name run as a program. */
const BARE = new RegExp(
  `(["'])(?:${TOOLS})\\.exe\\1|(?<=\\(\\s*)(["'])(?:whoami|schtasks|powershell|taskkill|rundll32|icacls)\\2(?=\\s*,)`,
  "g",
);
/** A name handed to the helper, or joined to a folder. */
const BY_PATH = /\b(?:system32|exe|join)\($/;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return ["node_modules", "dist", "test", "fixtures"].includes(entry.name) ? [] : sources(path);
    }
    return /\.(ts|mjs)$/.test(entry.name) && !/\.test\.|test-support/.test(entry.name)
      ? [path]
      : [];
  });
}

/** The text before the innermost parenthesis that is still open at the end of `text`. */
function openCall(text: string): string {
  let depth = 0;
  for (let at = text.length - 1; at >= 0; at -= 1) {
    if (text[at] === ")") depth += 1;
    else if (text[at] === "(") {
      if (depth === 0) return text.slice(0, at + 1);
      depth -= 1;
    }
  }
  return "";
}

it("resolves a tool under %SystemRoot%\\System32, whatever the case of the variable", () => {
  expect(system32("taskkill.exe", { SYSTEMROOT: "D:\\Win" })).toBe(
    "D:\\Win\\System32\\taskkill.exe",
  );
  expect(system32("powershell.exe", {})).toBe(
    "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
  );
});

it("takes no SystemRoot that is empty or not an absolute drive path", () => {
  for (const odd of ["", ".", "Windows", "\\\\host\\share", "\\Windows"]) {
    expect(system32("whoami.exe", { SystemRoot: odd })).toBe("C:\\Windows\\System32\\whoami.exe");
  }
  expect(system32("whoami.exe", { SystemRoot: "D:\\Win\\" })).toBe("D:\\Win\\System32\\whoami.exe");
});

it("no source names a Windows system tool without its folder", () => {
  const found: string[] = [];
  for (const file of sources(PACKAGES)) {
    // Comment lines name tools too.
    const text = readFileSync(file, "utf8").replace(/^\s*(\*|\/\/|\/\*).*$/gm, "");
    for (const match of text.matchAll(BARE)) {
      if (BY_PATH.test(openCall(text.slice(0, match.index)))) continue;
      const line = text.slice(0, match.index).split("\n").length;
      found.push(`${relative(PACKAGES, file)}:${line} ${match[0]}`);
    }
  }
  expect(found).toEqual([]);
});
