/**
 * csp:scan (AD-80): the built client must run under `default-src 'self'` without
 * `'unsafe-inline'` scripts or `'unsafe-eval'`. Scans `dist/**` for an inline `<script>`, an
 * inline event-handler attribute, and `eval(` / `Function(` (with or without `new`) in scripts.
 * Two allowed hits: zod's `allowsEval` probe, which never runs because the client sets zod's
 * `jitless` before any schema is built (`src/zod-jitless.ts`), and the pinned PixiJS 8.23.0
 * `Function(` sites in `meadow-pixi*` chunks, which never run because the renderer imports
 * `pixi.js/unsafe-eval` first (AD-84). The runtime check is `npm run meadow:bench`.
 *
 * Usage: node packages/web/scripts/csp-scan.ts [distDir]   (exit 1 on any finding)
 */
import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface Finding {
  file: string;
  rule: "inline-script" | "inline-handler" | "eval" | "new-function" | "pixi-allowlist";
  /** A short excerpt around the hit (≤ 60 characters). */
  excerpt: string;
}

const SCRIPT_TAG = /<script\b([^>]*)>/gi;
const HAS_SRC = /(?:^|\s)src\s*=/i;
const HTML_TAG = /<[a-zA-Z][^>]*>/g;
const HANDLER = /(?:^|[\s"'/])on[a-z]+\s*=/i;
const EVAL_CALL = /(?<![\w$.])eval\s*\(/;
const FUNCTION_CALL = /(?<![\w$.])(?:new\s+)?Function\s*\(/g;
/** zod 4's `allowsEval` probe as the bundler prints it; dead code under `jitless` (src/zod-jitless.ts). */
const ZOD_EVAL_PROBE = /^Function\(``\),!0\}catch\{return!1\}/;

/**
 * The `Function(` sites of PixiJS 8.23.0 as the bundler prints them, read from the built chunk:
 * the argument-name lists. Anything else, or the same text outside a `meadow-pixi*` file, is an
 * ordinary finding.
 */
export const PIXI_FUNCTION_SITES: readonly RegExp[] = [
  /^Function\(\s*[`"']param1[`"']\s*,\s*[`"']param2[`"']\s*,\s*[`"']param3[`"']/,
  /^Function\(\s*[`"']uv[`"']\s*,\s*[`"']data[`"']\s*,\s*[`"']dataInt32[`"']\s*,\s*[`"']offset[`"']/,
  /^Function\(\s*[`"']r[`"']\s*,\s*[`"']s[`"']\s*,\s*[`"']sD[`"']/,
  /^Function\(\s*[`"']ud[`"']\s*,\s*[`"']uv[`"']\s*,\s*[`"']renderer[`"']\s*,\s*[`"']syncData[`"']/,
  /^Function\(\s*[`"']ps[`"']\s*,\s*[`"']f32v[`"']\s*,\s*[`"']u32v[`"']/,
];
/** How many PixiJS sites the pinned build holds; a different count fails the scan. */
export const PIXI_FUNCTION_SITE_COUNT = 5;

const isPixiChunk = (file: string): boolean => basename(file).startsWith("meadow-pixi");

/** The part of a hit from its `Function(` (without a leading `new `). */
function siteText(text: string, hit: RegExpExecArray): string {
  return text.slice(hit.index + hit[0].indexOf("Function"), hit.index + hit[0].length + 120);
}

/** Pinned PixiJS `Function(` sites in one `meadow-pixi*` file; 0 elsewhere. */
export function countPixiSites(file: string, text: string): number {
  if (!isPixiChunk(file)) return 0;
  let count = 0;
  for (const hit of text.matchAll(FUNCTION_CALL)) {
    const at = siteText(text, hit);
    if (PIXI_FUNCTION_SITES.some((site) => site.test(at))) count++;
  }
  return count;
}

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
  for (const fnHit of text.matchAll(FUNCTION_CALL)) {
    const isZodProbe =
      text.slice(Math.max(0, fnHit.index - 11), fnHit.index) === "try{return " &&
      ZOD_EVAL_PROBE.test(text.slice(fnHit.index));
    if (isZodProbe) continue;
    if (isPixiChunk(file) && PIXI_FUNCTION_SITES.some((site) => site.test(siteText(text, fnHit)))) {
      continue;
    }
    findings.push({ file, rule: "new-function", excerpt: excerpt(text, fnHit.index) });
  }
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
  let pixiFiles = 0;
  let pixiSites = 0;
  for (const path of walk(distDir)) {
    const name = relative(distDir, path);
    if (/\.html?$/i.test(path)) findings.push(...scanHtml(name, readFileSync(path, "utf8")));
    else if (/\.m?js$/i.test(path)) {
      const text = readFileSync(path, "utf8");
      findings.push(...scanScript(name, text));
      if (isPixiChunk(name)) {
        pixiFiles++;
        pixiSites += countPixiSites(name, text);
      }
    }
  }
  if (pixiFiles > 0 && pixiSites !== PIXI_FUNCTION_SITE_COUNT) {
    findings.push({
      file: "meadow-pixi*",
      rule: "pixi-allowlist",
      excerpt: `${pixiSites} pinned PixiJS Function( sites, expected ${PIXI_FUNCTION_SITE_COUNT}`,
    });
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
