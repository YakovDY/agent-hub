import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { t } from "../i18n/uk.ts";
import { ConversationNav, isToolsShortcut, OutlineList } from "./ConversationNav.tsx";
import { ConversationScroll } from "./ConversationScroll.tsx";

describe("conversation anchors and search", () => {
  it("renders row 2 with the arrows and the Tools toggle, and the panel hidden", () => {
    const html = renderToStaticMarkup(
      <ConversationNav
        loadOutline={async () => ({ sessionId: "s", entries: [], more: false })}
        onJump={async () => "held"}
        getPositions={() => null}
        headItemId={null}
      />,
    );
    // Row 2: ↑ ↓ and the toggle, with their accessible names.
    expect(html).toContain(`aria-label="${t("nav.prevLabel")}" title="${t("nav.prevLabel")}">↑<`);
    expect(html).toContain(`aria-label="${t("nav.nextLabel")}" title="${t("nav.nextLabel")}">↓<`);
    expect(html).toMatch(
      new RegExp(
        `<button[^>]*class="nav-tools"[^>]*aria-expanded="false"[^>]*aria-controls="conv-tools-[^"]+"[^>]*title="${t("nav.toolsTitle").replace(/[()/]/g, "\\$&")}"[^>]*><span class="nav-tools-label">${t("nav.tools")}`,
      ),
    );
    // The panel exists but is hidden while closed; it is a named region.
    expect(html).toMatch(
      new RegExp(`<section id="conv-tools-[^"]+" aria-label="${t("nav.toolsRegion")}"[^>]*hidden`),
    );
    expect(html).not.toContain("outline-panel");
  });

  it("puts the status in row 1 of the bar and the extra content in the panel", () => {
    const html = renderToStaticMarkup(
      <ConversationNav
        loadOutline={async () => ({ sessionId: "s", entries: [], more: false })}
        onJump={async () => "held"}
        getPositions={() => null}
        headItemId={null}
        leading={<span>short-status</span>}
        extra={<p>panel-extra</p>}
      />,
    );
    const bar = html.slice(html.indexOf("conversation-nav-bar"), html.indexOf("</section>"));
    expect(bar.indexOf("short-status")).toBeLessThan(bar.indexOf("nav-step"));
    expect(bar.indexOf("panel-extra")).toBeGreaterThan(bar.indexOf(t("nav.mine")));
    expect(bar.indexOf(t("nav.mine"))).toBeGreaterThan(bar.indexOf("nav-tools"));
  });

  it("opens the tools on / only outside text fields and without modifiers", () => {
    const base = {
      key: "/",
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      target: { tagName: "DIV" },
    };
    expect(isToolsShortcut(base)).toBe(true);
    expect(isToolsShortcut({ ...base, target: { tagName: "INPUT" } })).toBe(false);
    expect(isToolsShortcut({ ...base, target: { tagName: "TEXTAREA" } })).toBe(false);
    expect(isToolsShortcut({ ...base, target: { tagName: "DIV", isContentEditable: true } })).toBe(
      false,
    );
    expect(isToolsShortcut({ ...base, metaKey: true })).toBe(false);
    expect(isToolsShortcut({ ...base, ctrlKey: true })).toBe(false);
    expect(isToolsShortcut({ ...base, key: "f" })).toBe(false);
    // Focus on <body> (after a click on the messages) still counts.
    expect(isToolsShortcut({ ...base, target: { tagName: "BODY" } })).toBe(true);
  });

  it("lists entries with their text, or says nothing was found", () => {
    const entry = { itemId: "m1:0", kind: "user_text" as const, at: null, text: "hello <b>" };
    const list = renderToStaticMarkup(
      <OutlineList
        entries={[entry]}
        more={true}
        emptyText={t("nav.nothingFound")}
        onPick={() => {}}
      />,
    );
    expect(list).toContain("hello &lt;b&gt;");
    expect(list).toContain(t("nav.moreMatches"));
    expect(
      renderToStaticMarkup(
        <OutlineList
          entries={[]}
          more={false}
          emptyText={t("nav.nothingFound")}
          onPick={() => {}}
        />,
      ),
    ).toContain(t("nav.nothingFound"));
  });

  it("marks the searched text in each snippet, case-insensitive, the current one strong (FB-42)", () => {
    const entries = [
      { itemId: "a", kind: "user_text" as const, at: null, text: "Find <Me> and me" },
      { itemId: "b", kind: "assistant_text" as const, at: null, text: "no me here" },
    ];
    const html = renderToStaticMarkup(
      <OutlineList
        entries={entries}
        more={false}
        emptyText=""
        onPick={() => {}}
        query="me"
        current="b"
      />,
    );
    expect(html).toContain('<mark class="search-mark">Me</mark>');
    expect(html).toContain('<mark class="search-mark">me</mark>');
    expect(html).toContain('<mark class="search-mark search-mark-current">me</mark>');
    expect(html).toContain("&lt;");
    expect(html).not.toContain("<Me>");
    const plain = renderToStaticMarkup(
      <OutlineList entries={entries} more={false} emptyText="" onPick={() => {}} />,
    );
    expect(plain).not.toContain("<mark");
  });

  it("renders the scroll area around its children, without the new-messages button", () => {
    const html = renderToStaticMarkup(
      <ConversationScroll items={[{ itemId: "a" }]}>
        <p>child</p>
      </ConversationScroll>,
    );
    expect(html).toContain("conversation-scroll");
    expect(html).toContain("<p>child</p>");
    expect(html).not.toContain(t("nav.newMessages"));
  });
});
