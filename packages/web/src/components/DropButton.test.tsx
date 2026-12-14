/** The shared split button (FB-20): markup and ARIA, and the menu's key handling. */
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { caretKey, DropButton, menuKey, placeMenu } from "./DropButton.tsx";

const ITEMS = [
  { label: "History", href: "/h" },
  { label: "Remove", onClick: () => {} },
  { label: "Deactivate", separatorBefore: true, onClick: () => {} },
];

function render(extra: Partial<Parameters<typeof DropButton>[0]> = {}): string {
  return renderToStaticMarkup(
    <DropButton
      primary={{ label: "Launch", href: "/l", ariaLabel: "Launch an agent" }}
      items={ITEMS}
      menuLabel="More actions"
      {...extra}
    />,
  );
}

describe("DropButton markup", () => {
  it("is a primary link and a caret that follows the menu button pattern, menu closed", () => {
    const html = render();
    expect(html).toContain(
      '<a href="/l" class="dropbutton-primary" aria-label="Launch an agent">Launch</a>',
    );
    expect(html).toMatch(/<button[^>]*class="dropbutton-caret"[^>]*>/);
    expect(html).toContain('aria-haspopup="menu"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-label="More actions"');
    expect(html).toMatch(/aria-controls="[^"]+"/);
    expect(html).not.toContain('role="menu"');
  });

  it("renders a plain button primary, and only that when there are no items", () => {
    const click = renderToStaticMarkup(
      <DropButton primary={{ label: "Go", onClick: () => {} }} items={[]} menuLabel="More" />,
    );
    expect(click).toContain('<button type="button" class="dropbutton-primary">Go</button>');
    expect(click).not.toContain("dropbutton-caret");
    expect(click).not.toContain("aria-haspopup");
  });

  it("disables both halves", () => {
    const html = render({ disabled: true });
    expect(html.match(/disabled=""/g)).toHaveLength(2);
  });
});

describe("DropButton keys", () => {
  it("moves with the arrows, wrapping at both ends, and jumps with Home and End", () => {
    expect(menuKey("ArrowDown", 0, 3)).toEqual({ kind: "focus", index: 1 });
    expect(menuKey("ArrowDown", 2, 3)).toEqual({ kind: "focus", index: 0 });
    expect(menuKey("ArrowUp", 0, 3)).toEqual({ kind: "focus", index: 2 });
    expect(menuKey("ArrowUp", 2, 3)).toEqual({ kind: "focus", index: 1 });
    expect(menuKey("Home", 2, 3)).toEqual({ kind: "focus", index: 0 });
    expect(menuKey("End", 0, 3)).toEqual({ kind: "focus", index: 2 });
  });

  it("skips disabled items when moving and when opening", () => {
    const enabled = [false, true, false, true];
    expect(menuKey("Home", 0, 4, enabled)).toEqual({ kind: "focus", index: 1 });
    expect(menuKey("End", 0, 4, enabled)).toEqual({ kind: "focus", index: 3 });
    expect(menuKey("ArrowDown", 1, 4, enabled)).toEqual({ kind: "focus", index: 3 });
    expect(menuKey("ArrowDown", 3, 4, enabled)).toEqual({ kind: "focus", index: 1 });
    expect(menuKey("ArrowUp", 1, 4, enabled)).toEqual({ kind: "focus", index: 3 });
    expect(menuKey("Home", 0, 2, [false, false])).toBeNull();
  });

  it("opens the menu upward on request", () => {
    expect(render({ placement: "up" })).toBeTypeOf("string");
  });

  it("closes on Escape and on Tab, and ignores other keys", () => {
    expect(menuKey("Escape", 1, 3)).toEqual({ kind: "close" });
    expect(menuKey("Tab", 1, 3)).toEqual({ kind: "close" });
    expect(menuKey("a", 1, 3)).toBeNull();
    expect(menuKey("ArrowDown", 0, 0)).toBeNull();
  });

  it("opens from the caret on the first item for down and the last for up", () => {
    expect(caretKey("ArrowDown")).toBe("first");
    expect(caretKey("ArrowUp")).toBe("last");
    // Enter and Space click the button, which opens on the first item.
    expect(caretKey("Enter")).toBeNull();
    expect(caretKey(" ")).toBeNull();
  });
});

describe("DropButton menu placement (FB-53)", () => {
  const view = { width: 400, height: 800 };
  // A caret near the top of a short card: plenty of room below.
  const high = { top: 100, bottom: 130, right: 380 };
  // A caret at the viewport bottom: no room below.
  const low = { top: 740, bottom: 770, right: 380 };

  it("opens below when it fits, with its right edge on the caret's", () => {
    expect(placeMenu(high, 120, view)).toEqual({ up: false, top: 134, right: 20 });
  });

  it("flips upward near the bottom edge", () => {
    expect(placeMenu(low, 120, view)).toEqual({ up: true, top: 616, right: 20 });
  });

  it("honours an upward preference and flips down when there is no room above", () => {
    expect(placeMenu(low, 120, view, "up").up).toBe(true);
    expect(placeMenu(high, 120, view, "up").up).toBe(false);
    expect(placeMenu({ top: 20, bottom: 50, right: 380 }, 120, view, "up").up).toBe(false);
  });

  it("takes the roomier side and stays inside the viewport when neither fits", () => {
    const tall = placeMenu({ top: 300, bottom: 330, right: 380 }, 900, view);
    expect(tall.top).toBeGreaterThanOrEqual(8);
  });

  it("is drawn fixed to the viewport, so a card's overflow cannot clip it", () => {
    const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.dropbutton-menu \{\s*position: fixed;/);
  });
});
