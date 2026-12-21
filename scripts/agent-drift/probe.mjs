#!/usr/bin/env node
// What changed in Claude Code since the hub was last tested against it (FB-64 D5).
// Costs no model turn and touches nothing of the user's: every probe runs in an empty temporary
// profile. The only outside requests are two npm dist-tag reads and, when the installed package carries
// no changelog, one changelog download; --offline skips them.
//
//   npm run agent:drift [-- --text] [-- --offline] [-- --record]
//
// Exit 0: nothing changed. 1: something did. 2: the probe itself failed.
import { execFileSync } from "node:child_process";
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { entriesBetween } from "./lib/changelog.mjs";
import { CHANGELOG_URL, distTags, fetchText } from "./lib/net.mjs";
import { GROUPS, runGroup } from "./lib/probes.mjs";
import { compareProbes, findBaseline, formatText, standing } from "./lib/report.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SHAPES_DIR = join(ROOT, "packages", "core", "fixtures", "shapes");
const args = new Set(process.argv.slice(2));

function findClaude() {
  const configured = process.env.AGENT_DRIFT_CLAUDE;
  const candidates = [
    configured,
    ...(process.env.PATH ?? "").split(delimiter).map((d) => join(d, "claude")),
    join(homedir(), ".local", "bin", "claude"),
  ];
  for (const path of candidates) {
    if (!path) continue;
    try {
      accessSync(path, constants.X_OK);
      return path;
    } catch {}
  }
  return null;
}

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

async function main() {
  const claudeBin = findClaude();
  if (claudeBin === null) throw new Error("claude is not on PATH");
  const supported = readJson(
    join(ROOT, "packages", "provider-claude", "src", "supported-versions.json"),
  );
  const events = readJson(join(ROOT, "packages", "hook-shim", "events.json")).events;
  const installed =
    /^\s*v?(\d+\.\d+\.\d+)/.exec(
      execFileSync(claudeBin, ["--version"], { encoding: "utf8", timeout: 5000 }),
    )?.[1] ?? null;
  const sdkPackage = join(
    ROOT,
    "node_modules",
    "@anthropic-ai",
    "claude-agent-sdk",
    "package.json",
  );
  const sdkInstalled = existsSync(sdkPackage) ? readJson(sdkPackage).version : null;

  // Published versions and the changelog (outside requests; nothing about the user is sent).
  let published = null;
  const notes = [];
  if (!args.has("--offline")) {
    published = {};
    for (const [label, name] of [
      ["claude-code", "@anthropic-ai/claude-code"],
      ["claude-agent-sdk", "@anthropic-ai/claude-agent-sdk"],
    ]) {
      try {
        published[label] = await distTags(name);
      } catch (error) {
        published[label] = `unavailable (${error.message})`;
      }
    }
  }
  const changelog = { source: "unavailable", entries: [] };
  if (installed !== null) {
    let text = null;
    try {
      const real = realpathSync(claudeBin);
      for (const dir of [dirname(real), dirname(dirname(real))]) {
        if (text === null && existsSync(join(dir, "CHANGELOG.md"))) {
          text = readFileSync(join(dir, "CHANGELOG.md"), "utf8");
          changelog.source = "the installed package";
        }
      }
    } catch {}
    if (text === null && !args.has("--offline")) {
      try {
        text = await fetchText(CHANGELOG_URL);
        changelog.source = CHANGELOG_URL;
      } catch (error) {
        notes.push(`changelog unavailable (${error.message})`);
      }
    }
    if (text !== null)
      changelog.entries = entriesBetween(text, supported.claude.testedUpTo, installed);
  }

  // The probes: one group each, in parallel, each in its own empty profile.
  const options = {
    claudeBin,
    eventNames: events.map((e) => e.event),
    requiredFields: Object.fromEntries(events.map((e) => [e.event, e.requiredFields])),
  };
  const current = {};
  const failures = {};
  await Promise.all(
    Object.entries(GROUPS).map(async ([group, names]) => {
      try {
        Object.assign(current, await runGroup(group, options));
      } catch (error) {
        for (const name of names) failures[name] = String(error?.message ?? error).slice(0, 200);
      }
    }),
  );

  if (args.has("--record")) {
    if (Object.keys(failures).length > 0)
      throw new Error(`not recorded, probes failed: ${Object.keys(failures).join(", ")}`);
    if (installed === null) throw new Error("not recorded, the installed version is unknown");
    mkdirSync(SHAPES_DIR, { recursive: true });
    const path = join(SHAPES_DIR, `claude-${installed}.json`);
    writeFileSync(
      path,
      `${JSON.stringify({ claudeVersion: installed, sdkVersion: sdkInstalled, probes: current }, null, 2)}\n`,
    );
    try {
      // The repository's formatter keeps the file as `biome check` expects it.
      execFileSync("npx", ["biome", "format", "--write", path], {
        cwd: ROOT,
        stdio: "ignore",
        timeout: 30_000,
      });
    } catch {}
    console.log(`recorded ${path}`);
    return 0;
  }

  const baseline = findBaseline(SHAPES_DIR, installed);
  const probes = compareProbes(baseline?.data, current, failures);
  const state = standing(installed, supported.claude);
  const reasons = [];
  if (state !== "tested") reasons.push(`Claude Code ${installed ?? "version"} is ${state}`);
  if (baseline === null) reasons.push("no recorded baseline of shapes");
  else if (baseline.version !== installed)
    reasons.push(`the baseline is of ${baseline.version}, not of the installed version`);
  for (const [name, probe] of Object.entries(probes))
    if (probe.status !== "pass") reasons.push(`${name} ${probe.status}`);
  if (changelog.entries.length > 0)
    reasons.push(`${changelog.entries.length} changelog entries since the last tested version`);
  const report = {
    versions: {
      installed,
      testedUpTo: supported.claude.testedUpTo,
      minimum: supported.claude.minimum,
      standing: state,
      sdkInstalled,
      sdkTestedUpTo: supported.sdk.testedUpTo,
      published,
    },
    changelog,
    baseline: { version: baseline?.version ?? null, exact: baseline?.version === installed },
    probes,
    notes,
    changed: reasons.length > 0,
    reasons,
  };
  console.log(args.has("--text") ? formatText(report) : JSON.stringify(report, null, 2));
  return report.changed ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(`agent-drift: ${error?.message ?? error}`);
    process.exit(2);
  },
);
