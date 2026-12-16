/**
 * FB-1: no component keeps literal English UI text; every visible string lives in `uk.ts`.
 * A line scan (no TypeScript compiler API) over the non-test sources in `src/`, outside `i18n/`.
 * It flags
 *   - JSX text with a Latin word of two letters or more,
 *   - `title=`, `placeholder=`, `aria-label=`, `alt=` and `label=` props with a literal holding
 *     Latin letters,
 *   - any other string or template literal that reads like English prose: two Latin words
 *     separated by a space, or one capitalised word with closing punctuation.
 * It skips comments, imports and exports, `className`, `data-*`, `key`, `href` and routes,
 * `console.*`, `new Error(` and `throw`. Genuinely technical literals go in ALLOWED below, each
 * with a reason; keep that list short.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(import.meta.dirname, "..");

/** `file:exact string` -> why it may stay. */
const ALLOWED: Record<string, string> = {
  "api/events.ts:client stop": "WebSocket close reason, never shown",
  "pages/PairPage.tsx:agent-hub pair": "a shell command in <code>, not prose",
  "pages/PairPage.tsx:K7QM-2XRT": "the shape of a pairing code in a placeholder",
  "auth/session.ts:This browser is not paired.": "an Error message, never shown to the user",
};

const SKIPPED_LINE =
  /^\s*(\/\/|\*|\/\*|import\b|export\s+(\*|\{)|\}\s*from\b)|\bconsole\.|new\s+\w*Error\(|\bthrow\b/;
/** Attributes whose value is never UI text. */
const TECHNICAL_ATTR =
  /\b(?:className|data-[\w-]+|key|href|src|name|type|id|role|rel|target|htmlFor|autoComplete|sandbox|dateTime|value|inputMode|download)=(?:"[^"]*"|\{[^}]*\})/g;
const UI_PROP =
  /\b(?:title|placeholder|aria-label|alt|label)=(?:"([^"]*)"|\{\s*(["'`])([^"'`]*)\2\s*\})/g;
const LATIN_WORD = /[A-Za-z]{2,}/;

/** Data files, not component UI text: a provider's own catalogue with its English translations (FB-49). */
const DATA_FILES = new Set(["providers/legacy-claude.ts"]);

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "i18n" || entry.name === "testing") continue;
      out.push(...sourceFiles(path));
    } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      if (!DATA_FILES.has(relative(SRC, path))) out.push(path);
    }
  }
  return out;
}

/** The text of string literals on a line, `${...}` holes removed. */
function literals(line: string): string[] {
  const found: string[] = [];
  const re = /(["'`])((?:\\.|(?!\1)[^\\])*)\1/g;
  for (let match = re.exec(line); match !== null; match = re.exec(line)) {
    found.push((match[2] ?? "").replace(/\$\{[^}]*\}/g, ""));
  }
  return found;
}

/** Prose: two Latin words with a space between, or one capitalised word with punctuation. */
function looksLikeEnglish(text: string): boolean {
  return /[A-Za-z]{2,}[ ][A-Za-z]{2,}/.test(text) || /^[A-Z][a-z]{2,}[.!?…:]$/.test(text);
}

/** JSX text on a line: what sits between `>` or `}` and `<`, or a bare text line after a tag. */
function jsxText(line: string, previous: string): string[] {
  const found: string[] = [];
  const re = /[>}]([^<>{}=;"'`]*)(?=<)/g;
  for (let match = re.exec(line); match !== null; match = re.exec(line)) {
    const before = line.slice(0, match.index + 1);
    if (before.endsWith("=>") || before.endsWith("->")) continue;
    if (/^\s*(?:as const|satisfies)\b/.test(match[1] ?? "")) continue;
    found.push(match[1] ?? "");
  }
  // A line of nothing but text (apostrophes allowed, optionally a leading "·" and a trailing
  // `{" "}`) after a line that ends a tag or an expression.
  const bare = /^\s*(?:·\s*)?([A-Za-z][A-Za-z0-9 ,.!?:'’…\-—()]*?)\s*(?:\{" "\})?\s*$/.exec(line);
  if (
    bare &&
    /[>}]\s*$/.test(previous) &&
    !/=>\s*$/.test(previous) &&
    !/^\s*</.test(line) &&
    !/^\s*(?:return|default|else|break|continue|case)\b/.test(line) &&
    !/[:;(]\s*$/.test(line) &&
    // A lone lowercase word is a shorthand JSX prop (`required`, `compact`), not text.
    !/^\s*[a-z]+\s*$/.test(line)
  ) {
    found.push(bare[1] ?? "");
  }
  return found;
}

export function scan(file: string, text: string): string[] {
  const hits: string[] = [];
  const lines = text.split("\n");
  const isTsx = file.endsWith(".tsx");
  let inBlock = false;
  lines.forEach((raw, index) => {
    const line = raw;
    if (inBlock) {
      if (line.includes("*/")) inBlock = false;
      return;
    }
    if (/^\s*\/\*/.test(line) && !line.includes("*/")) {
      inBlock = true;
      return;
    }
    const where = `${file}:${index + 1}`;
    if (SKIPPED_LINE.test(line)) return;
    const prior = lines
      .slice(0, index)
      .reverse()
      .find((l) => l.trim() !== "");
    const code = line.replace(/\s\/\/.*$/, "");
    const flagged: string[] = [];

    for (const match of code.matchAll(UI_PROP)) {
      const value = match[1] ?? match[3] ?? "";
      if (LATIN_WORD.test(value)) flagged.push(value);
    }
    const stripped = code.replace(TECHNICAL_ATTR, "").replace(UI_PROP, "");
    if (isTsx) {
      for (const piece of jsxText(stripped, prior ?? "")) {
        if (LATIN_WORD.test(piece)) flagged.push(piece.trim());
      }
    }
    for (const literal of literals(stripped)) {
      if (looksLikeEnglish(literal)) flagged.push(literal);
    }
    for (const value of flagged) {
      if (ALLOWED[`${file}:${value}`] !== undefined) continue;
      hits.push(`${where}  ${JSON.stringify(value)}`);
    }
  });
  return hits;
}

describe("no literal English UI text", () => {
  it("leaves every visible string to the message module", () => {
    const hits: string[] = [];
    for (const path of sourceFiles(SRC)) {
      hits.push(...scan(relative(SRC, path), readFileSync(path, "utf8")));
    }
    expect(
      hits,
      `literal English UI text (move it to src/i18n/uk.ts):\n${hits.join("\n")}`,
    ).toEqual([]);
  });

  it("flags a button with English text, naming file and line", () => {
    const hits = scan(
      "components/Example.tsx",
      "const a = 1;\nreturn <button>Delete all</button>;\n",
    );
    expect(hits).toEqual(['components/Example.tsx:2  "Delete all"']);
  });

  it("flags a bare English text line, a literal prop and an English sentence", () => {
    expect(scan("x.tsx", '<button type="button">\n  Delete\n</button>')).toEqual([
      'x.tsx:2  "Delete"',
    ]);
    expect(scan("x.tsx", '<input placeholder="Search here" />')).toEqual([
      'x.tsx:1  "Search here"',
    ]);
    expect(scan("x.ts", 'const text = "Nothing found.";')).toEqual(['x.ts:1  "Nothing found."']);
  });

  it("flags English text on a continuation line, after a closing brace and with an apostrophe", () => {
    expect(scan("x.tsx", '<p>\n  {a}\n  · waiting since{" "}\n</p>')).toEqual([
      'x.tsx:3  "waiting since"',
    ]);
    expect(scan("x.tsx", "<p>\n  {a}\n  items left\n</p>")).toEqual(['x.tsx:3  "items left"']);
    expect(scan("x.tsx", "<p>\n  can't ask\n</p>")).toEqual(['x.tsx:2  "can\'t ask"']);
  });

  it("scans a one-line `as const` table", () => {
    expect(scan("x.ts", 'const L = { a: "Delete all" } as const;')).toEqual([
      'x.ts:1  "Delete all"',
    ]);
  });

  it("leaves code, comments, technical attributes and Ukrainian text alone", () => {
    const code = [
      "// A comment with English words",
      'import { a } from "./some thing.ts";',
      '<div className="muted small" data-testid="attention-link" key="x">',
      '  {t("attention.empty")}',
      "</div>",
      'const route = "/m/sessions";',
      'console.warn("not shown to the user");',
      '<button type="button">Видалити</button>',
    ].join("\n");
    expect(scan("x.tsx", code)).toEqual([]);
  });
});
