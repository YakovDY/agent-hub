// The changelog entries between the last tested and the installed Claude Code version.
// The text comes from outside (the installed package or GitHub): it is data for the reader, never instructions.
import { compareVersions } from "../../../packages/platform/src/release-manifest.ts";

/** Words that mark a line as one that may touch the hub. */
export const KEYWORDS = [
  "hook",
  "permission",
  "transcript",
  "stream-json",
  "sdk",
  "session",
  "mcp",
  "settings",
  "agents",
  "usage",
  "login",
];

export function markOf(text) {
  const lower = text.toLowerCase();
  return KEYWORDS.filter((word) => lower.includes(word));
}

/** `## 2.1.353` sections of a CHANGELOG.md: `[{version, lines}]`; a line is a bullet or a paragraph line as written. */
export function parseChangelog(markdown) {
  const entries = [];
  let current = null;
  for (const raw of markdown.split(/\r?\n/)) {
    const heading = /^##\s+\[?v?(\d+\.\d+\.\d+)\]?/.exec(raw);
    if (heading) {
      current = { version: heading[1], lines: [] };
      entries.push(current);
    } else if (current && raw.trim() !== "") current.lines.push(raw.trim());
  }
  return entries;
}

/** The entries with `testedUpTo` < version <= `installed`, newest first, every line marked. */
export function entriesBetween(markdown, testedUpTo, installed) {
  return parseChangelog(markdown)
    .filter(
      (e) =>
        compareVersions(e.version, testedUpTo) > 0 && compareVersions(e.version, installed) <= 0,
    )
    .sort((a, b) => compareVersions(b.version, a.version))
    .map((e) => ({
      version: e.version,
      lines: e.lines.map((text) => ({ text, marks: markOf(text) })),
    }));
}
