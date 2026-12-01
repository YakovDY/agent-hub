/**
 * Records `claude agents --json` fixtures from agent-hub's own sessions (C15, AD-36).
 *
 *   node --conditions=development e2e/src/record-fixtures.ts
 *
 * It starts idle harness sessions under `<repo>/sandbox/e2e/record/` (no model turn), reads
 * `claude --version`, runs `claude agents --json` until they are listed, and writes only the
 * rows under `<repo>/sandbox/` to `packages/core/fixtures/claude-<version>/agents-json.json`
 * with that prefix replaced by `$SANDBOX`. The raw output (every session on the Mac) stays in
 * memory and is never printed.
 */
import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { filterFixtureRows, writeFixture } from "./fixture-filter.ts";
import { HarnessSession, writeHarnessSettings } from "./harness.ts";
import { claudeBin, E2E_ROOT, e2eDir, FIXTURES_ROOT, SANDBOX_ROOT } from "./support/paths.ts";

const run = promisify(execFile);
const MAX_BUFFER = 16 * 1024 * 1024;

/** `2.1.333 (Claude Code)` → `2.1.333`. */
export function parseClaudeVersion(output: string): string {
  const match = /^\s*(\d+\.\d+\.\d+)/.exec(output);
  if (!match?.[1]) throw new Error("unrecognised `claude --version` output");
  return match[1];
}

async function agentsJson(bin: string): Promise<unknown> {
  const { stdout } = await run(bin, ["agents", "--json"], {
    cwd: E2E_ROOT,
    maxBuffer: MAX_BUFFER,
    timeout: 10_000,
  });
  return JSON.parse(stdout);
}

function listedIds(raw: unknown): Set<string> {
  if (!Array.isArray(raw)) return new Set();
  return new Set(
    raw.flatMap((row) =>
      row && typeof row === "object" && typeof row.sessionId === "string" ? [row.sessionId] : [],
    ),
  );
}

export async function recordFixtures(): Promise<{ path: string; rows: number }> {
  const bin = claudeBin();
  const root = e2eDir("record");
  const sub = e2eDir("record/sub");
  const settingsPath = writeHarnessSettings();
  const sessions = [root, sub].map((cwd) => HarnessSession.start({ cwd, settingsPath }));
  try {
    const { stdout } = await run(bin, ["--version"], { cwd: E2E_ROOT });
    const version = parseClaudeVersion(stdout);
    const wanted = sessions.map((s) => s.sessionId);
    let raw: unknown = [];
    const deadline = Date.now() + 20_000;
    for (;;) {
      raw = await agentsJson(bin);
      const ids = listedIds(raw);
      if (wanted.every((id) => ids.has(id))) break;
      if (sessions.some((s) => !s.running)) throw new Error("a harness session exited early");
      if (Date.now() > deadline) throw new Error("harness sessions were not listed in 20 s");
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    const rows = filterFixtureRows(raw, SANDBOX_ROOT);
    const path = join(FIXTURES_ROOT, `claude-${version}`, "agents-json.json");
    writeFixture(path, rows);
    return { path, rows: rows.length };
  } finally {
    await Promise.all(sessions.map((s) => s.close()));
  }
}

if (import.meta.main) {
  const { path, rows } = await recordFixtures();
  process.stdout.write(`record-fixtures: wrote ${rows} sandbox rows to ${path}\n`);
}
