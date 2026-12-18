/** FB-49 P11: the ring sits after the model chip and before the battery; no text buttons. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8");

describe("context ring css (FB-49 P11)", () => {
  it("needs no push after the model chip and before the battery", () => {
    expect(css).toMatch(
      /\.composer-actions \.picker-chip \+ \.ctx-chip,\n\.composer-actions \.ctx-chip \+ \.usage-chip \{\n {2}margin-left: 0;/,
    );
  });
  it("hides the percent below 360 px", () => {
    expect(css).toMatch(/@media \(max-width: 359px\) \{\n {2}\.ctx-label \{\n {4}display: none;/);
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
