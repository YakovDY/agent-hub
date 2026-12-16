/**
 * FB-49 AD-100 / AD-115: the web asks the provider layer, never the provider's name. Outside
 * `providers/`, no `"claude"` literal and no comparison with a `provider` value; a session reaches
 * its provider only through the helpers of `providers/capabilities.ts`.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(import.meta.dirname, "..");

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "providers") continue;
      out.push(...sources(path));
    } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      out.push(path);
    }
  }
  return out;
}

const CLAUDE_LITERAL = /["'`]claude["'`]/;
/** `provider ===` something, or `=== x.provider`; a check against undefined or null is no comparison of names. */
const PROVIDER_COMPARE =
  /\bprovider\s*[!=]==(?!\s*(?:undefined|null)\b)|[!=]==\s*[\w.?]*\bprovider\b(?!\w)/;
const COMMENT = /^\s*(\/\/|\*|\/\*)/;

/** `file:line  text` of every offending line. */
export function violations(file: string, text: string): string[] {
  const hits: string[] = [];
  text.split("\n").forEach((line, index) => {
    if (COMMENT.test(line)) return;
    const code = line.replace(/\s\/\/.*$/, "");
    if (CLAUDE_LITERAL.test(code) || PROVIDER_COMPARE.test(code)) {
      hits.push(`${file}:${index + 1}  ${line.trim()}`);
    }
  });
  return hits;
}

describe("provider boundary (AD-100)", () => {
  it("keeps the provider's name and comparisons inside providers/", () => {
    const hits: string[] = [];
    for (const path of sources(SRC)) {
      hits.push(...violations(relative(SRC, path), readFileSync(path, "utf8")));
    }
    expect(hits, hits.join("\n")).toEqual([]);
  });

  it("fails on a planted literal or comparison", () => {
    expect(violations("x.ts", 'if (id === "claude") run();')).toHaveLength(1);
    expect(violations("x.ts", "const a = session.provider === other;")).toHaveLength(1);
    expect(violations("x.ts", "const a = p.id === session.provider;")).toHaveLength(1);
    expect(violations("x.ts", "if (provider === other) run();")).toHaveLength(1);
    expect(violations("x.ts", "if (provider !== undefined) run();")).toEqual([]);
    expect(violations("x.ts", "// provider === 'claude' in a comment")).toEqual([]);
    expect(violations("x.ts", "const a = provider.id === choiceId;")).toEqual([]);
  });
});
