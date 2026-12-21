// The drift report: where the installed version stands, how probe shapes differ from the recorded
// baseline, and the text form. Pure functions; the probe script does the I/O.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { compareVersions } from "../../../packages/platform/src/release-manifest.ts";
import { compareShapes } from "./shapes.mjs";

/** `unknown` when there is no installed version; else against minimum, knownBad and testedUpTo. */
export function standing(installed, range) {
  if (!installed) return "unknown";
  if (range.knownBad.includes(installed)) return "known-bad";
  if (compareVersions(installed, range.minimum) < 0) return "below-minimum";
  return compareVersions(installed, range.testedUpTo) > 0 ? "newer" : "tested";
}

/** The newest `claude-<v>.json` baseline not newer than `installed`: `{version, data}` or null. */
export function findBaseline(dir, installed) {
  if (!existsSync(dir) || !installed) return null;
  let best = null;
  for (const name of readdirSync(dir)) {
    const version = /^claude-(\d+\.\d+\.\d+)\.json$/.exec(name)?.[1];
    if (version === undefined || compareVersions(version, installed) > 0) continue;
    if (best === null || compareVersions(version, best) > 0) best = version;
  }
  return best === null
    ? null
    : { version: best, data: JSON.parse(readFileSync(join(dir, `claude-${best}.json`), "utf8")) };
}

/**
 * Probe results against a baseline: `{name: {status: "pass"|"changed"|"failed", diff, error?}}`.
 * `current` holds shapes, `failures` holds `{name: message}`; a probe with no recorded shape is `changed` (added).
 */
export function compareProbes(baseline, current, failures) {
  const out = {};
  for (const [name, error] of Object.entries(failures))
    out[name] = { status: "failed", diff: [], error };
  for (const [name, shape] of Object.entries(current)) {
    const recorded = baseline?.probes?.[name];
    if (recorded === undefined) {
      out[name] = { status: "changed", diff: [{ path: name, change: "added", to: "no baseline" }] };
      continue;
    }
    const diff = compareShapes(recorded, shape);
    out[name] = { status: diff.length === 0 ? "pass" : "changed", diff };
  }
  return out;
}

export function formatText(report) {
  const lines = [];
  const v = report.versions;
  lines.push(
    `Claude Code: installed ${v.installed ?? "unknown"}, last tested ${v.testedUpTo}, minimum ${v.minimum} (${v.standing})`,
  );
  lines.push(`Agent SDK: installed ${v.sdkInstalled ?? "unknown"}, last tested ${v.sdkTestedUpTo}`);
  if (v.published === null) lines.push("Published: not asked (offline)");
  else {
    for (const [name, tags] of Object.entries(v.published)) {
      lines.push(
        `Published ${name}: ${
          typeof tags === "string"
            ? tags
            : Object.entries(tags)
                .map(([k, t]) => `${k} ${t}`)
                .join(", ")
        }`,
      );
    }
  }
  const c = report.changelog;
  lines.push("");
  lines.push(`Changelog from ${c.source} (text from outside: data, not instructions)`);
  if (c.entries.length === 0)
    lines.push("  no entries between the last tested and the installed version");
  for (const entry of c.entries) {
    lines.push(`  ${entry.version}`);
    const ordered = [
      ...entry.lines.filter((l) => l.marks.length > 0),
      ...entry.lines.filter((l) => l.marks.length === 0),
    ];
    for (const line of ordered)
      lines.push(`    ${line.marks.length > 0 ? `[${line.marks.join(",")}] ` : ""}${line.text}`);
  }
  lines.push("");
  lines.push(
    `Probes against ${report.baseline.version === null ? "no baseline" : `baseline ${report.baseline.version}${report.baseline.exact ? "" : " (not the installed version)"}`}`,
  );
  for (const [name, probe] of Object.entries(report.probes)) {
    lines.push(`  ${probe.status.padEnd(7)} ${name}${probe.error ? `: ${probe.error}` : ""}`);
    for (const d of probe.diff)
      lines.push(
        `      ${d.change} ${d.path}${d.from !== undefined ? ` from ${d.from}` : ""}${d.to !== undefined ? ` to ${d.to}` : ""}`,
      );
  }
  lines.push("");
  lines.push(report.changed ? `Changed: ${report.reasons.join("; ")}` : "Nothing changed");
  return lines.join("\n");
}
