/**
 * FB-77: nothing in the desktop sidebar scrolls it sideways. Long prompt lines, paths, URLs and
 * model ids wrap or ellipsize inside their own box; code blocks and tables scroll by themselves;
 * the sidebar clips sideways only as a last safety net.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8");

/** The declarations of the first rule whose selector list is exactly `selector`. */
function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|\\n)${escaped} \\{([^}]*)\\}`).exec(css);
  if (!match) throw new Error(`no rule ${selector}`);
  return match[1] as string;
}

describe("no horizontal scroll in the sidebar (FB-77)", () => {
  it("pins the launch prompt's width to its box and wraps long lines inside it", () => {
    const area = rule(".prompt-box textarea");
    // `field-sizing: content` alone sized the width to the longest line too.
    expect(area).toMatch(/width: 100%/);
    expect(area).toMatch(/min-width: 0/);
    expect(area).toMatch(/max-width: 100%/);
    expect(area).toMatch(/white-space: pre-wrap/);
    expect(area).toMatch(/overflow-wrap: anywhere/);
    expect(area).toMatch(/max-height: 22em/);
    for (const box of [".launch-card", ".launch-body", ".prompt-box"]) {
      expect(rule(box)).toMatch(/grid-template-columns: minmax\(0, 1fr\)/);
    }
  });

  it("keeps the option row and its fields inside the card", () => {
    expect(rule(".option-row")).toMatch(/minmax\(min\(190px, 100%\), 1fr\)/);
    expect(rule(".option-row > *")).toMatch(/min-width: 0/);
    const field = rule(".option-field");
    expect(field).toMatch(/grid-template-columns: minmax\(0, 1fr\) auto/);
    expect(field).toMatch(/overflow-wrap: anywhere/);
  });

  it("gives the conversation a panel-wide column; code and tables scroll inside themselves", () => {
    expect(rule(".conversation")).toMatch(/grid-template-columns: minmax\(0, 1fr\)/);
    expect(rule(".conversation > li")).toMatch(/min-width: 0/);
    expect(rule(".markdown")).toMatch(/overflow-wrap: anywhere/);
    const pre = rule(".markdown pre");
    expect(pre).toMatch(/white-space: pre;/);
    expect(pre).toMatch(/overflow-x: auto/);
    expect(rule(".markdown table")).toMatch(/overflow-x: auto/);
  });

  it("ellipsizes a long model name in the composer chip", () => {
    expect(rule(".composer-actions .picker-chip")).toMatch(/flex: 1 1 0/);
    expect(rule(".picker-chip .chipbtn")).toMatch(/max-width: 100%/);
    expect(rule(".chip-text")).toMatch(/text-overflow: ellipsis/);
  });

  it("sizes settings and metrics cards to the panel, not their widest line", () => {
    for (const grid of [".card-body", ".settings-stack", ".idle-body", ".chart", ".chart-rows"]) {
      expect(rule(grid)).toMatch(/grid-template-columns: minmax\(0, 1fr\)/);
    }
    expect(rule(".form-row")).toMatch(/flex-wrap: wrap/);
  });

  it("clips the sidebar sideways only as the last safety net", () => {
    const sidebar = rule(".hub-sidebar");
    expect(sidebar).toMatch(/overflow-y: auto/);
    expect(sidebar).toMatch(/overflow-x: clip/);
  });
});
