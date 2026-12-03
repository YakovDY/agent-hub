/**
 * csp:scan (AD-80): the built client must run under `default-src 'self'` without
 * `'unsafe-inline'` scripts or `'unsafe-eval'`. Scans `dist/**` for an inline `<script>`, an
 * inline event-handler attribute, and `eval(` / `new Function(` in scripts.
 *
 * Usage: node packages/web/scripts/csp-scan.ts [distDir]   (exit 1 on any finding)
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface Finding {
  file: string;
  rule: "inline-script" | "inline-handler" | "eval" | "new-function";
  /** A short excerpt around the hit (≤ 60 characters). */
  excerpt: string;
}

const SCRIPT_TAG = /<script\b([^>]*)>/gi;
const HAS_SRC = /(?:^|\s)src\s*=/i;
const HTML_TAG = /<[a-zA-Z][^>]*>/g;
const HANDLER = /(?:^|[\s"'/])on[a-z]+\s*=/i;
const EVAL_CALL = /(?<![\w$.])eval\s*\(/;
const NEW_FUNCTION = /new\s+Function\s*\(/;

function excerpt(text: string, index: number): string {
  return text.slice(Math.max(0, index - 15), index + 45).replace(/\s+/g, " ");
}

/** Findings in one HTML document. */
export function scanHtml(file: string, text: string): Finding[] {
  const findings: Finding[] = [];
  for (const match of text.matchAll(SCRIPT_TAG)) {
    if (!HAS_SRC.test(match[1] ?? "")) {
      findings.push({ file, rule: "inline-script", excerpt: excerpt(text, match.index) });
    }
  }
  for (const match of text.matchAll(HTML_TAG)) {
    // Attributes only: drop the tag name, then look for `onxxx=`.
    const attributes = match[0].replace(/^<[a-zA-Z][^\s>/]*/, "");
    if (HANDLER.test(attributes)) {
      findings.push({ file, rule: "inline-handler", excerpt: excerpt(text, match.index) });
    }
  }
  return findings;
}

/** Findings in one JavaScript file. */
export function scanScript(file: string, text: string): Finding[] {
  const findings: Finding[] = [];
  const evalHit = EVAL_CALL.exec(text);
  if (evalHit) findings.push({ file, rule: "eval", excerpt: excerpt(text, evalHit.index) });
  const fnHit = NEW_FUNCTION.exec(text);
  if (fnHit) findings.push({ file, rule: "new-function", excerpt: excerpt(text, fnHit.index) });
  return findings;
}

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else yield path;
  }
}

/** Scans every `.html`, `.js` and `.mjs` file under `distDir`. */
export function scanDist(distDir: string): Finding[] {
  const findings: Finding[] = [];
  for (const path of walk(distDir)) {
    const name = relative(distDir, path);
    if (/\.html?$/i.test(path)) findings.push(...scanHtml(name, readFileSync(path, "utf8")));
    else if (/\.m?js$/i.test(path)) findings.push(...scanScript(name, readFileSync(path, "utf8")));
  }
  return findings;
}

const isMain =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const dist = resolve(
    process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), "..", "dist"),
  );
  let findings: Finding[];
  try {
    findings = scanDist(dist);
  } catch (error) {
    console.error(`csp:scan: cannot read ${dist}: ${(error as Error).message}`);
    process.exit(1);
  }
  if (findings.length > 0) {
    for (const f of findings) console.error(`csp:scan: ${f.rule} in ${f.file}: ${f.excerpt}`);
    process.exit(1);
  }
  console.log("csp:scan: no inline script, inline handler or eval in the built client");
}
