/** FB-48: the phone conversation toolbar order and the rules that keep the page from scrolling sideways. */
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ConversationNav } from "../components/ConversationNav.tsx";

const css = readFileSync(new URL("./phone.css", import.meta.url), "utf8");

describe("phone conversation layout (FB-48)", () => {
  it("puts the step arrows in the toolbar row, before the tools toggle and its panel", () => {
    const html = renderToStaticMarkup(
      <ConversationNav
        leading={<span className="conversation-status">live</span>}
        extra={null}
        disabled={false}
        loadOutline={async () => ({ entries: [], more: false }) as never}
        onJump={async () => "held"}
        onHighlight={() => {}}
        getPositions={() => null}
        headItemId={null}
        headAt={null}
        describeError={() => "error"}
      />,
    );
    const bar = html.indexOf("conversation-nav-bar");
    const steps = html.indexOf('class="btn-group"');
    const tools = html.indexOf('class="nav-tools"');
    const panel = html.indexOf("conversation-nav-open");
    expect(bar).toBeGreaterThan(-1);
    expect(steps).toBeGreaterThan(bar);
    expect(tools).toBeGreaterThan(steps);
    expect(panel).toBeGreaterThan(tools);
    // The toolbar stays one row, so the panel hangs right under the toggle.
    expect(css).toMatch(/\.phone \.conversation-nav-bar \{[^}]*flex-wrap: nowrap/);
  });

  it("keeps long lines inside their own block and the list column from growing", () => {
    expect(css).toMatch(/\.phone \.conversation \{[^}]*grid-template-columns: minmax\(0, 1fr\)/);
    expect(css).toMatch(/\.phone \.markdown pre \{[^}]*overflow-x: auto/);
    expect(css).toMatch(/\.phone \.markdown table \{[^}]*overflow-x: auto/);
  });
});
