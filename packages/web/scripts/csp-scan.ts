/**
 * csp:scan (AD-80): the built client must run under `default-src 'self'` without
 * `'unsafe-inline'` scripts or `'unsafe-eval'`. Scans `dist/**` for an inline `<script>`, an
 * inline event-handler attribute, and `eval(` / `Function(` (with or without `new`) in scripts.
 * Two allowed hits: zod's `allowsEval` probe, which never runs because the client sets zod's
 * `jitless` before any schema is built (`src/zod-jitless.ts`; it has to be in the probe's own chunk,
 * because a shared chunk runs before the one that imports it), and the pinned PixiJS 8.23.0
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
  rule:
    | "inline-script"
    | "inline-handler"
    | "eval"
    | "new-function"
    | "zod-probe"
    | "pixi-allowlist"
    | "meadow-eager";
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

/** Hits of each pinned PixiJS pattern in one `meadow-pixi*` file (all 0 elsewhere). */
export function countPixiSites(file: string, text: string): number[] {
  const counts = PIXI_FUNCTION_SITES.map(() => 0);
  if (!isPixiChunk(file)) return counts;
  for (const hit of text.matchAll(FUNCTION_CALL)) {
    const at = siteText(text, hit);
    const index = PIXI_FUNCTION_SITES.findIndex((site) => site.test(at));
    if (index >= 0) counts[index] = (counts[index] as number) + 1;
  }
  return counts;
}

const SCRIPT_SRC = /<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi;
const MODULE_PRELOAD =
  /<link\b[^>]*\brel\s*=\s*["']modulepreload["'][^>]*\bhref\s*=\s*["']([^"']+)["']/gi;
/** Static `import "x"`, `import … from "x"`, `export … from "x"`; a dynamic `import("x")` is not one. */
const STATIC_IMPORT = /\b(?:import|export)\s*(?:[\w$*{}\s,]*?\bfrom\s*)?["']([^"']+\.m?js)["']/g;

/**
 * The PixiJS chunks a page loads eagerly: every `meadow-pixi*` file reachable from the page's
 * `<script src>` and `modulepreload` links through static imports (AD-83). They must only be
 * reached through the meadow's dynamic `import()`, so `/` and `/m/` stay light and the phone
 * entry never loads PixiJS.
 */
export function eagerPixiChunks(distDir: string, htmlPath: string): string[] {
  const html = readFileSync(htmlPath, "utf8");
  const queue: string[] = [];
  for (const re of [SCRIPT_SRC, MODULE_PRELOAD]) {
    for (const match of html.matchAll(re)) {
      const url = match[1] as string;
      if (/^(?:[a-z]+:)?\/\//i.test(url)) continue;
      queue.push(url.startsWith("/") ? join(distDir, url) : resolve(dirname(htmlPath), url));
    }
  }
  const seen = new Set<string>();
  const found: string[] = [];
  while (queue.length > 0) {
    const path = queue.pop() as string;
    if (seen.has(path)) continue;
    seen.add(path);
    if (isPixiChunk(path)) found.push(relative(distDir, path));
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch {
      continue;
    }
    for (const match of text.matchAll(STATIC_IMPORT)) {
      const spec = match[1] as string;
      queue.push(spec.startsWith("/") ? join(distDir, spec) : resolve(dirname(path), spec));
    }
  }
  return found;
}

/** Whether a script holds zod's eval probe but not the setting that keeps it from running. */
export function probesEval(text: string): boolean {
  return (
    /allowsEval|try\{return Function\(``\),!0\}/.test(text) && !/jitless:\s*(!0|true)/.test(text)
  );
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
  const pixiSites = PIXI_FUNCTION_SITES.map(() => 0);
  for (const path of walk(distDir)) {
    const name = relative(distDir, path);
    if (/\.html?$/i.test(path)) {
      findings.push(...scanHtml(name, readFileSync(path, "utf8")));
      for (const chunk of eagerPixiChunks(distDir, path)) {
        findings.push({
          file: name,
          rule: "meadow-eager",
          excerpt: `${chunk} is loaded eagerly (only the meadow's dynamic import may load it)`,
        });
      }
    } else if (/\.m?js$/i.test(path)) {
      const text = readFileSync(path, "utf8");
      findings.push(...scanScript(name, text));
      if (probesEval(text)) {
        findings.push({
          file: name,
          rule: "zod-probe",
          excerpt: "no `jitless` in zod's own chunk",
        });
      }
      if (isPixiChunk(name)) {
        pixiFiles++;
        countPixiSites(name, text).forEach((n, i) => {
          pixiSites[i] = (pixiSites[i] as number) + n;
        });
      }
    }
  }
  // Each pinned pattern must appear exactly once (one site per pattern, not just five in all).
  if (pixiFiles > 0 && pixiSites.some((n) => n !== 1)) {
    findings.push({
      file: "meadow-pixi*",
      rule: "pixi-allowlist",
      excerpt: `PixiJS Function( sites per pinned pattern ${pixiSites.join(",")}, expected ${PIXI_FUNCTION_SITE_COUNT} ones`,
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
