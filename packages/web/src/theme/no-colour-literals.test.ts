/**
 * FB-43: every colour of the client lives in `theme/tokens.css`. The two stylesheets that style
 * components use `var(--…)` only: no hex colour, no colour function, no named colour. The only
 * fixed whites (toggle knob, pairing QR) are tokens in `tokens.css` as well.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string): string =>
  readFileSync(new URL(path, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** Colour literals the stylesheets may not hold; `ALLOWED` lists justified exceptions (none). */
const LITERALS = [
  /#[0-9a-fA-F]{3,8}\b/g,
  /\b(?:rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch)\(/g,
  // Named colours, not property names such as `white-space` or custom properties like `--red`.
  /(?<![-\w])(?:white|black|red|green|blue|orange|yellow|purple|gray|grey|pink|brown)(?![-\w])/g,
];
const ALLOWED: readonly string[] = [];

function hits(css: string): string[] {
  const found: string[] = [];
  for (const pattern of LITERALS) {
    for (const match of css.matchAll(pattern)) {
      if (!ALLOWED.includes(match[0])) found.push(match[0]);
    }
  }
  return found;
}

describe("no colour literals outside tokens.css (FB-43)", () => {
  it("styles.css uses tokens only", () => {
    expect(hits(read("../styles.css"))).toEqual([]);
  });

  it("phone.css uses tokens only", () => {
    expect(hits(read("../phone/phone.css"))).toEqual([]);
  });

  it("the legacy aliases are gone: no rule uses --bg, --fg, --muted, --attention, --error", () => {
    for (const file of ["../styles.css", "../phone/phone.css"]) {
      const css = read(file);
      for (const name of ["bg", "fg", "muted", "code-bg", "attention", "error", "toggle-on"]) {
        expect(css, `${file} --${name}`).not.toMatch(new RegExp(`var\\(--${name}[,)]`));
      }
    }
  });

  it("every var(--token) a stylesheet reads is defined", () => {
    const tokens = read("./tokens.css");
    const defined = new Set([...tokens.matchAll(/--([\w-]+)\s*:/g)].map((m) => m[1]));
    // Set by components on the element (inline custom properties) or by a parent rule.
    const local = new Set(["project-color", "swatch", "sidebar-width", "sw"]);
    for (const file of ["../styles.css", "../phone/phone.css"]) {
      const css = read(file);
      const own = new Set([...css.matchAll(/--([\w-]+)\s*:/g)].map((m) => m[1]));
      const used = new Set([...css.matchAll(/var\(--([\w-]+)/g)].map((m) => m[1]));
      const missing = [...used].filter(
        (name) => !defined.has(name) && !own.has(name) && !local.has(name as string),
      );
      expect(missing, file).toEqual([]);
    }
  });
});
