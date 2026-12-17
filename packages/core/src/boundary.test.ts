/**
 * FB-15 / FB-49 (AD-115) boundary. The domain layer may not reach `src/providers`, the Claude SDK
 * or the host protocol (FB-15), and the core and the Claude plugin are separated by five checks:
 *
 * 1. no core file imports `@agent-hub/provider-*`, `@anthropic-ai/*` or `@agent-hub/contract/host`;
 * 2. no core file names Claude, Swttch, PhpStorm or Anthropic in code (comments stripped);
 * 3. the core's package.json has no `@anthropic-ai/*` dependency;
 * 4. the Claude package does not import from `packages/core/src` (pending P4b, see below);
 * 5. the web names no provider outside `providers/`.
 *
 * Checks 1 and 2 are ratchets: `KNOWN_*` lists what still violates them (each entry is work the
 * epic has not moved yet) and the test fails for a NEW offender and for an entry that is clean
 * again (delete it), so the lists only shrink. On a failure the import chain is shown.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = dirname(fileURLToPath(import.meta.url));
const PACKAGES = resolve(SRC, "..", "..");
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

/** Comments removed (block and line), strings kept: a name in prose is no coupling. */
function code(path: string): string {
  return readFileSync(path, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

const coreFiles = (): string[] => walk(SRC).filter((path) => path.endsWith(".ts") && !isTest(path));
const rel = (path: string): string => relative(SRC, path);

/**
 * Check 1 still fails here: the sender-backed control port (`api/steer-control.ts`) and the sender
 * ports it types (`api/steer-ports.ts`) carry host frames; they serve the API test harness and
 * move into the plugin when the harness drives the steer commands through a fake gateway.
 */
const KNOWN_IMPORTS = new Set(["api/steer-control.ts", "api/steer-ports.ts"]);

/**
 * Check 2: files that still name Claude (the default provider's wiring, the seam, history, the
 * Claude-shaped session store, FB-15 history). P4b (sessions upsert, hosts) and P10 shrink this.
 */
const KNOWN_NAMES = new Set([
  "api/census.ts",
  "api/history-route.ts",
  "api/steer-control.ts",
  "config-defaults.ts",
  "config.ts",
  "domain/artifacts.ts",
  "domain/conversation.ts",
  "domain/roster-sink.ts",
  "main.ts",
  "providers/claude-seam.ts",
  "providers/gateway-reads.ts",
  "providers/runtime/runtime.ts",
  "store/hosts.ts",
  "store/sessions.ts",
]);

describe("core boundary (AD-115, FB-49 P6)", () => {
  it("1. imports no provider package, Anthropic package or host protocol (ratchet)", () => {
    const forbidden = [/^@agent-hub\/provider-/, ...FORBIDDEN];
    const offenders = coreFiles()
      .filter((path) => specifiers(path).some((spec) => forbidden.some((p) => p.test(spec))))
      .map(rel)
      .sort();
    expect(offenders.filter((file) => !KNOWN_IMPORTS.has(file))).toEqual([]);
    expect([...KNOWN_IMPORTS].filter((file) => !offenders.includes(file))).toEqual([]);
  });

  it("2. names no agent product in code outside the known files (ratchet)", () => {
    const names = /claude|swttch|phpstorm|anthropic/i;
    const offenders = coreFiles()
      .filter((path) => names.test(code(path)))
      .map(rel)
      .sort();
    expect(offenders.filter((file) => !KNOWN_NAMES.has(file))).toEqual([]);
    expect([...KNOWN_NAMES].filter((file) => !offenders.includes(file))).toEqual([]);
  });

  it("3. depends on no @anthropic-ai package", () => {
    const manifest = JSON.parse(readFileSync(join(SRC, "..", "package.json"), "utf8")) as Record<
      string,
      Record<string, string> | undefined
    >;
    const names = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]
      .flatMap((key) => Object.keys(manifest[key] ?? {}))
      .filter((name) => name.startsWith("@anthropic-ai/"));
    expect(names).toEqual([]);
  });

  it("4 (P4b-2b part): no non-test file of the Claude package imports the core roster or its sink", () => {
    const claudeSrc = join(PACKAGES, "provider-claude", "src");
    const offenders = walk(claudeSrc)
      .filter((path) => /\.ts$/.test(path) && !isTest(path))
      .filter((path) =>
        specifiers(path).some((spec) =>
          /^@agent-hub\/core\/internal\/domain\/roster(?:-sink)?(?:\.ts)?$/.test(spec),
        ),
      )
      .map((path) => relative(claudeSrc, path));
    expect(offenders).toEqual([]);
  });

  // The plugin still imports `@agent-hub/core/internal/*` (the stores, the ports): pending P4b-3,
  // which moves `hosts` and the hook census into the plugin's own storage.
  it.todo("4. the Claude package imports nothing from packages/core/src (pending P4b)");

  it("5. the web names no provider outside providers/ (see web/src/providers/boundary.test.ts)", () => {
    const web = join(PACKAGES, "web", "src");
    const files = walk(web).filter(
      (path) =>
        /\.tsx?$/.test(path) &&
        !/\.test\.tsx?$/.test(path) &&
        !relative(web, path).startsWith("providers/"),
    );
    const hits = files
      .filter((path) => /["'`]claude["'`]/.test(code(path)))
      .map((p) => relative(web, p));
    expect(hits).toEqual([]);
  });
});
