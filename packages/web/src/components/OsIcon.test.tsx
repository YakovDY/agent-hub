/** FB-125: a computer shown by its system. */
import type { CoreOs, Machine } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { computerItems } from "./ComputersMenu.tsx";
import { OsIcon } from "./OsIcon.tsx";

const html = (os: CoreOs | null) => renderToStaticMarkup(<OsIcon os={os} />);

describe("OsIcon", () => {
  it("shows the system's logo, named; WSL has the penguin and its own name", () => {
    expect(html("macos")).toContain('data-glyph="apple"');
    expect(html("windows")).toContain('aria-label="Windows"');
    expect(html("linux")).toContain('data-glyph="tux"');
    expect(html("wsl")).toContain('data-glyph="tux"');
    expect(html("wsl")).toContain('aria-label="WSL"');
  });

  it("shows a plain computer when the system is not known", () => {
    expect(html(null)).toContain('data-glyph="computer"');
  });

  it("marks every row of the computers menu, with the open hub's name in full", () => {
    const name = "A very long name of a computer that stands here";
    const items = computerItems([{ label: "Study", os: "linux" } as Machine], 0, () => {}, {
      name,
      os: "macos",
    });
    expect(items[0]?.label).toContain(name);
    expect(items.every((item) => item.icon !== undefined)).toBe(true);
  });
});
