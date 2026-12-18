/** FB-49 P11, FB-91: the ring sits after the model chip; the battery lives in the header. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8");

describe("context ring css (FB-49 P11)", () => {
  it("needs no push after the model chip", () => {
    expect(css).toMatch(/\.composer-actions \.picker-chip \+ \.ctx-chip \{\n {2}margin-left: 0;/);
  });
  it("hides the percent on a narrow composer (container query), not by viewport", () => {
    expect(css).toMatch(
      /@container composer \(max-width: 339px\) \{\n {2}\.ctx-label \{\n {4}display: none;/,
    );
  });
  it("gives way in order: effort text, then percent, then gaps; never the model name", () => {
    const at = (selector: string) => {
      const found = [
        ...css.matchAll(/@container composer \(max-width: (\d+)px\) \{\n {2}([^{]+)\{/g),
      ];
      return found.find((m) => m[2]?.includes(selector))?.[1];
    };
    const effort = Number(at(".chip-effort"));
    const percent = Number(at(".ctx-label"));
    const gaps = Number(at(".composer-actions"));
    expect(effort).toBeGreaterThan(percent);
    expect(percent).toBeGreaterThan(gaps);
    expect(css).not.toMatch(/@container composer[^{]*\{\n {2}\.chip-text \{\n {4}display: none/);
  });
  it("leaves no composer-row rule for the battery", () => {
    expect(css).not.toMatch(/\.composer-actions[^{]*\.usage-chip/);
  });
  it("colours the ring by tokens only", () => {
    const block = css.slice(
      css.indexOf("Context-window ring"),
      css.indexOf("Usage limits indicator"),
    );
    expect(block).not.toMatch(/#[0-9a-fA-F]{3,6}\b/);
    expect(block).toContain("var(--warn)");
    expect(block).toContain("var(--danger)");
  });
});
