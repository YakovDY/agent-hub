/**
 * FB-43: the contrast of every token pair the interface relies on (UX spec section 7), in all six
 * theme x mode combinations, measured with the WCAG 2.x relative-luminance formula over the
 * `light-dark()` pairs of `tokens.css`. Text pairs need 4.5:1, control boundaries 3:1.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { THEME_IDS } from "./theme.ts";

const CSS = readFileSync(new URL("./tokens.css", import.meta.url), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

type Mode = "light" | "dark";
type Palette = Record<string, string>;

/** The `light-dark(#a, #b)` hex tokens of the block whose selector names `.theme-<id>`. */
function themeTable(id: string, mode: Mode): Palette {
  const table: Palette = {};
  for (const block of CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = block[1] ?? "";
    if (!selector.includes(`.theme-${id}`)) continue;
    for (const token of (block[2] ?? "").matchAll(
      /--([\w-]+):\s*light-dark\(\s*(#[0-9a-fA-F]{6})\s*,\s*(#[0-9a-fA-F]{6})\s*\)/g,
    )) {
      table[token[1] as string] = (mode === "light" ? token[2] : token[3]) as string;
    }
  }
  return table;
}

function channel(hex: string, at: number): number {
  const value = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  return 0.2126 * channel(hex, 1) + 0.7152 * channel(hex, 3) + 0.0722 * channel(hex, 5);
}

function ratio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const SURFACES = ["surface-0", "surface-1", "surface-2", "surface-sunken", "surface-overlay"];
const FIELDS = [...SURFACES, "input-bg"];
const SEMANTIC = ["ok", "warn", "danger", "idle", "asleep"];

/** [foreground, background] pairs that carry text. */
const TEXT_PAIRS: Array<[string, string]> = [
  ...["text", "text-muted"].flatMap(
    (fg): Array<[string, string]> => [
      ...FIELDS.map((bg): [string, string] => [fg, bg]),
      [fg, "control-bg"],
      [fg, "control-bg-hover"],
    ],
  ),
  ["accent-text", "surface-1"],
  ["accent-text", "surface-2"],
  ["accent-text", "surface-sunken"],
  ["accent-text", "accent-soft"],
  ["on-accent", "accent"],
  ["on-accent", "accent-hover"],
  ["on-accent", "warn"],
  ["danger", "surface-1"],
  ...SEMANTIC.map((name): [string, string] => [name, `${name}-soft`]),
];

/** [boundary, background] pairs of a control's edge or a state mark. */
const BOUNDARY_PAIRS: Array<[string, string]> = [
  ...["surface-0", "surface-1", "surface-2", "surface-sunken", "input-bg"].map(
    (bg): [string, string] => ["border-strong", bg],
  ),
  ["accent", "surface-1"],
  ["accent", "surface-2"],
  ["focus-ring", "surface-1"],
  ["focus-ring", "surface-2"],
  ["focus-ring", "surface-sunken"],
  ["toggle-off", "surface-1"],
  ["toggle-off", "surface-2"],
  ["ok", "surface-2"],
  ["warn", "surface-1"],
  ["danger", "surface-1"],
];

describe("theme tokens: contrast (FB-43)", () => {
  for (const id of THEME_IDS) {
    for (const mode of ["light", "dark"] as const) {
      const table = themeTable(id, mode);
      const get = (name: string): string => {
        const value = table[name];
        if (value === undefined) throw new Error(`${id}/${mode}: token --${name} is missing`);
        return value;
      };

      it(`${id} ${mode}: text pairs reach 4.5:1`, () => {
        const low = TEXT_PAIRS.map(([fg, bg]) => ({
          pair: `${fg} on ${bg}`,
          value: ratio(get(fg), get(bg)),
        })).filter((entry) => entry.value < 4.5);
        expect(low).toEqual([]);
      });

      it(`${id} ${mode}: control boundaries reach 3:1`, () => {
        const low = BOUNDARY_PAIRS.map(([fg, bg]) => ({
          pair: `${fg} on ${bg}`,
          value: ratio(get(fg), get(bg)),
        })).filter((entry) => entry.value < 3);
        expect(low).toEqual([]);
      });
    }
  }

  it("the ratio matches known WCAG values", () => {
    expect(ratio("#000000", "#ffffff")).toBeCloseTo(21, 1);
    expect(ratio("#777777", "#ffffff")).toBeCloseTo(4.48, 1);
  });

  it("every theme defines the same tokens", () => {
    const names = (id: string) => Object.keys(themeTable(id, "light")).sort();
    const first = names("clear");
    expect(first.length).toBeGreaterThan(25);
    for (const id of THEME_IDS) expect(names(id)).toEqual(first);
  });
});

/**
 * FB-74: the chart series tokens are the same in every theme (a separate `:root` block), so they
 * are checked against each theme's chart surfaces. Dark mode reaches 3:1 everywhere; in light mode
 * only the primary blue does, the orange and aqua (and the neutral "rest") are covered by visible
 * value labels and the table view instead, which the metrics tests assert.
 */
describe("chart series tokens (FB-74)", () => {
  const block = /(?:^|\})\s*:root\s*\{([^{}]*--series-1[^{}]*)\}/.exec(CSS)?.[1] ?? "";
  const pairOf = (name: string, mode: Mode): string => {
    const match = new RegExp(
      `--${name}:\\s*light-dark\\(\\s*(#[0-9a-fA-F]{6})\\s*,\\s*(#[0-9a-fA-F]{6})\\s*\\)`,
    ).exec(block);
    if (!match) throw new Error(`--${name} is missing from the chart token block`);
    return (mode === "light" ? match[1] : match[2]) as string;
  };
  const SERIES = ["series-1", "series-2", "series-3", "chart-neutral"];

  for (const id of THEME_IDS) {
    for (const mode of ["light", "dark"] as const) {
      it(`${id} ${mode}: series marks against the card and the tile surface`, () => {
        const table = themeTable(id, mode);
        for (const surface of ["surface-1", "surface-sunken"]) {
          const bg = table[surface] as string;
          for (const name of SERIES) {
            const value = ratio(pairOf(name, mode), bg);
            if (mode === "dark" || name === "series-1") {
              expect(value, `${name} on ${surface}`).toBeGreaterThanOrEqual(3);
            } else {
              // Label relief is required, but a mark must still be visible at all.
              expect(value, `${name} on ${surface}`).toBeGreaterThanOrEqual(2);
            }
          }
        }
      });
    }
  }

  it("the series are themed once, not per theme", () => {
    expect(block).not.toBe("");
    for (const id of THEME_IDS)
      expect(Object.keys(themeTable(id, "light"))).not.toContain("series-1");
  });
});
