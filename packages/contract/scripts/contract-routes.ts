/**
 * contract:routes: runs the core's API tests and fails when a described route or command was
 * never seen with a success, so its description was never compared with a real answer. It lists,
 * without failing, the events and declared error codes that no test produced.
 *
 * Usage: npm run contract:routes [-- <vitest options>]
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { COMMANDS, EVENTS, ROUTES } from "../src/index.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const ledger = mkdtempSync(join(tmpdir(), "ah-contract-"));
let status = 1;
const seen = new Set<string>();
try {
  const run = spawnSync(
    process.execPath,
    [
      join(root, "node_modules/vitest/vitest.mjs"),
      "run",
      "packages/core/test/api",
      ...process.argv.slice(2),
    ],
    { cwd: root, stdio: "inherit", env: { ...process.env, CONTRACT_LEDGER: ledger } },
  );
  status = run.status ?? 1;
  for (const file of readdirSync(ledger)) {
    for (const line of readFileSync(join(ledger, file), "utf8").split("\n")) seen.add(line);
  }
} finally {
  rmSync(ledger, { recursive: true, force: true });
}

const missing = [
  ...Object.keys(ROUTES).map((key) => `route ${key}`),
  ...Object.keys(COMMANDS).map((name) => `command ${name}`),
].filter((line) => !seen.has(line));

const unseen: string[] = Object.keys(EVENTS)
  .map((type) => `event ${type}`)
  .filter((line) => !seen.has(line));
// The common errors are every route's and would be listed once per route: left out.
for (const [key, entry] of [...Object.entries(ROUTES), ...Object.entries(COMMANDS)]) {
  for (const [code, codes] of Object.entries(entry.errors)) {
    for (const name of codes as readonly string[]) {
      const line = `error ${key} ${code} ${name}`;
      if (!seen.has(line)) unseen.push(line);
    }
  }
}

const total = Object.keys(ROUTES).length + Object.keys(COMMANDS).length;
process.stdout.write(
  `\ncontract:routes: ${total - missing.length} of ${total} seen with success\n`,
);
if (unseen.length > 0) {
  process.stdout.write(`Declared but never seen (${unseen.length}, not a failure):\n`);
  for (const line of unseen) process.stdout.write(`  ${line}\n`);
}
if (missing.length > 0) {
  process.stderr.write(`Never seen with a success:\n`);
  for (const line of missing) process.stderr.write(`  ${line}\n`);
}
process.exitCode = status !== 0 || missing.length > 0 ? 1 : 0;
