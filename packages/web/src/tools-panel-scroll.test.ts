/**
 * The open tools panel has exactly one scroller (2026-12-19): the panel inside the toolbar block
 * scrolls, the toolbar block is capped so a third of the conversation panel stays for the chat, and it does not scroll.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8");

/** All declaration blocks of rules whose selector list is exactly `selector`, in file order. */
function rules(selector: string): string[] {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const found = [...css.matchAll(new RegExp(`(?:^|\\n)${escaped} \\{([^}]*)\\}`, "g"))];
  return found.map((m) => m[1] as string);
}

describe("one scrollbar in the tools panel", () => {
  it("the panel is the scroller and has no viewport cap of its own", () => {
    const [panel] = rules(".conversation-nav-open");
    expect(panel).toMatch(/overflow-y: auto/);
    expect(panel).toMatch(/min-height: 0/);
    expect(panel).not.toMatch(/max-height/);
  });

  it("the toolbar block keeps a third or more of the conversation and does not scroll itself", () => {
    const last = rules(".conversation-nav").at(-1) ?? "";
    expect(last).toMatch(/max-height: max\(160px, calc\(67% - 150px\)\)/);
    expect(last).toMatch(/overflow: hidden/);
    expect(last).toMatch(/display: flex/);
  });

  it("the composer keeps its height while the tools are open", () => {
    expect(css).toMatch(/\.panel-foot:not\(:has\(\.pinned-request\)\) \{\s*flex-shrink: 0;/);
  });

  it("the search field stays in view above the results", () => {
    expect(rules(".conversation-search-bar")[0]).toMatch(/position: sticky/);
  });
});
