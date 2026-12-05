/**
 * FB-15 boundary: nothing under `src/domain` may reach `src/providers`, directly or through
 * another file, nor the Claude SDK or the host protocol. On a failure the import chain is shown.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DOMAIN = join(SRC, "domain");
const PROVIDERS = join(SRC, "providers");

const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])([^"']+)\1/g;
const FORBIDDEN = [/^@anthropic-ai\//, /^@agent-hub\/contract\/host(?:$|\/)/];

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

function isTest(path: string): boolean {
  return /\.test\.ts$/.test(path);
}

function specifiers(path: string): string[] {
  const source = readFileSync(path, "utf8");
  return [...source.matchAll(SPECIFIER)].map((match) => match[2] as string);
}

function resolveRelative(from: string, specifier: string): string | null {
  const base = resolve(dirname(from), specifier);
  for (const candidate of [base, `${base}.ts`, join(base, "index.ts")]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

/** Walks imports from `start`; returns the chain to the first forbidden target, else null. */
export function findViolation(starts: string[]): string[] | null {
  const seen = new Set<string>();
  const visit = (path: string, chain: string[]): string[] | null => {
    if (seen.has(path)) return null;
    seen.add(path);
    const here = [...chain, relative(SRC, path)];
    if (path.startsWith(`${PROVIDERS}/`)) return here;
    for (const specifier of specifiers(path)) {
      if (FORBIDDEN.some((pattern) => pattern.test(specifier))) return [...here, specifier];
      if (!specifier.startsWith(".")) continue;
      const target = resolveRelative(path, specifier);
      if (target === null) continue;
      const found = visit(target, here);
      if (found) return found;
    }
    return null;
  };
  for (const start of starts) {
    const found = visit(start, []);
    if (found) return found;
  }
  return null;
}

describe("domain boundary (FB-15)", () => {
  it("no domain file reaches providers/, @anthropic-ai/* or contract/host", () => {
    const starts = walk(DOMAIN).filter((path) => path.endsWith(".ts") && !isTest(path));
    expect(starts.length).toBeGreaterThan(0);
    const violation = findViolation(starts);
    expect(violation === null ? "" : violation.join(" -> ")).toBe("");
  });
});
