/**
 * Records one real Swttch registry entry as story 8's reference fixture (story 1.11, the
 * user's manual step 7; C15: fixtures come only from agent-hub's own sessions):
 *
 *   node --conditions=development e2e/src/record-registry-entry.ts [--registry-dir <dir>]
 *
 * Open a Swttch chat on agent-hub itself first. The script reads `<dir>/*.json` (default
 * `~/.claude-code-gui/cli-registry`) in memory, keeps only the entries whose `workingDir`
 * realpath is this checkout or under it, takes the newest by `startedAt`, replaces the control
 * token, `owner.argv1` and the checkout prefix (`$REPO`), redacts the values of unknown keys,
 * and writes `packages/core/fixtures/swttch-0.39.1/registry-entry.recorded.json`. It prints
 * only the written path and the key names. Entries of other folders are never printed or kept.
 * Exit 1 (file untouched) when no entry lies inside the checkout; 2 on bad arguments.
 */
import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { scrubRegistryEntry, selectRegistryEntry, writeFixture } from "./fixture-filter.ts";
import { FIXTURES_ROOT, REPO_ROOT } from "./support/paths.ts";

export const RECORDED_ENTRY_PATH = join(
  FIXTURES_ROOT,
  "swttch-0.39.1",
  "registry-entry.recorded.json",
);

/** Every key path of `value` (`owner.pid`), sorted; values are not read. */
export function keyPaths(value: unknown, prefix = ""): string[] {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return [];
  return Object.entries(value)
    .flatMap(([key, item]) => {
      const path = prefix === "" ? key : `${prefix}.${key}`;
      const nested = keyPaths(item, path);
      return nested.length > 0 ? nested : [path];
    })
    .sort();
}

function parseArgs(argv: readonly string[]): { registryDir: string } | null {
  let registryDir = join(homedir(), ".claude-code-gui", "cli-registry");
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--registry-dir" && argv[i + 1]) {
      registryDir = argv[i + 1] as string;
      i += 1;
    } else return null;
  }
  return { registryDir };
}

function readEntries(dir: string): unknown[] {
  const entries: unknown[] = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".json")) continue;
    try {
      entries.push(JSON.parse(readFileSync(join(dir, name), "utf8")));
    } catch {
      // A partly written or foreign file: skipped, never printed.
    }
  }
  return entries;
}

function main(): number {
  const args = parseArgs(process.argv.slice(2));
  if (!args) {
    process.stderr.write("Usage: record-registry-entry.ts [--registry-dir <dir>]\n");
    return 2;
  }
  let entries: unknown[];
  try {
    entries = readEntries(args.registryDir);
  } catch {
    process.stderr.write("record-registry-entry: the registry dir cannot be read.\n");
    return 1;
  }
  const entry = selectRegistryEntry(entries, REPO_ROOT);
  entries = [];
  if (!entry) {
    process.stderr.write(
      "record-registry-entry: no registry entry inside the agent-hub checkout; open a Swttch " +
        "chat on agent-hub first. Nothing written.\n",
    );
    return 1;
  }
  const scrubbed = scrubRegistryEntry(entry, REPO_ROOT);
  writeFixture(RECORDED_ENTRY_PATH, scrubbed);
  process.stdout.write(`${RECORDED_ENTRY_PATH}\n${keyPaths(scrubbed).join(", ")}\n`);
  return 0;
}

if (import.meta.main) process.exitCode = main();
