/**
 * `npm run e2e:changed` (FB-35): runs only the real-`claude` suites a change can break.
 *
 *   npm run e2e:changed                      # merge-base with main .. working tree (HEAD~1 on main)
 *   npm run e2e:changed -- --since <rev>     # <rev> .. working tree
 *   npm run e2e:changed -- --dry-run         # print the plan, run nothing
 *   npm run e2e:changed -- --paths a,b       # plan for these paths instead of git (testing)
 *
 * The plan comes from `select-map.ts` (documented in `docs/environment.md`). Gate groups run
 * first through `run.ts --only`, then the vitest e2e files; never two real-`claude` runs at once.
 * Exit code: the first failing run's, 0 when nothing needed running or all passed.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { type Plan, planFor } from "./select-map.ts";
import { REPO_ROOT } from "./support/paths.ts";

function git(args: string[]): string {
  return execFileSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" }).trim();
}

function tryGit(args: string[]): string | null {
  try {
    return git(args);
  } catch {
    return null;
  }
}

/** The base revision: `--since`, else merge-base with `main`, else the parent of HEAD. */
export function baseRevision(since: string | null): string {
  if (since !== null) return since;
  const head = git(["rev-parse", "HEAD"]);
  const base = tryGit(["merge-base", "main", "HEAD"]);
  if (base !== null && base !== head) return base;
  return tryGit(["rev-parse", "HEAD~1"]) ?? head;
}

/** Paths changed since `base`: committed, staged, unstaged and untracked. */
export function changedPaths(base: string): string[] {
  const lines = [
    ...git(["diff", "--name-only", base]).split("\n"),
    ...git(["ls-files", "--others", "--exclude-standard"]).split("\n"),
  ];
  return [...new Set(lines.filter((line) => line !== ""))].sort();
}

function option(argv: string[], name: string): string | null {
  const at = argv.indexOf(name);
  return at >= 0 ? (argv[at + 1] ?? null) : null;
}

export function describePlan(plan: Plan, base: string | null): string {
  const lines: string[] = [];
  lines.push(
    `e2e:changed: ${plan.reasons.length} changed path(s)${base ? ` since ${base.slice(0, 10)}` : ""}`,
  );
  const byRule = new Map<string, number>();
  for (const { rule } of plan.reasons) byRule.set(rule, (byRule.get(rule) ?? 0) + 1);
  for (const [rule, count] of byRule) lines.push(`  ${String(count).padStart(4)}  ${rule}`);
  if (plan.all) lines.push("  -> an unmapped or shared path changed: the full set runs");
  lines.push(`gate groups: ${plan.gate.length > 0 ? plan.gate.join(", ") : "none"}`);
  lines.push(`vitest e2e : ${plan.files.length > 0 ? plan.files.join(", ") : "none"}`);
  return lines.join("\n");
}

function run(command: string, args: string[]): number {
  process.stdout.write(`\n$ ${command} ${args.join(" ")}\n`);
  const result = spawnSync(command, args, {
    cwd: REPO_ROOT,
    stdio: "inherit",
    env: { ...process.env, AGENT_HUB_E2E: "1" },
  });
  return result.status ?? 1;
}

function main(argv: string[]): number {
  const explicit = option(argv, "--paths");
  let base: string | null = null;
  let paths: string[];
  if (explicit !== null) {
    paths = explicit.split(",").filter((part) => part !== "");
  } else {
    base = baseRevision(option(argv, "--since"));
    paths = changedPaths(base);
  }
  const plan = planFor(paths);
  process.stdout.write(`${describePlan(plan, base)}\n`);
  if (argv.includes("--dry-run")) return 0;
  let status = 0;
  if (plan.gate.length > 0) {
    status = run(process.execPath, [
      "--conditions=development",
      "e2e/src/run.ts",
      "--only",
      plan.gate.join(","),
    ]);
  }
  if (status === 0 && plan.files.length > 0) {
    status = run("npx", [
      "vitest",
      "run",
      ...plan.files.map((file) => `e2e/src/${file}.e2e.test.ts`),
    ]);
  }
  if (plan.gate.length === 0 && plan.files.length === 0) {
    process.stdout.write("Nothing to run: no real-claude suite can be affected.\n");
  }
  return status;
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === new URL(`file://${process.argv[1]}`).href
) {
  process.exitCode = main(process.argv.slice(2));
}
