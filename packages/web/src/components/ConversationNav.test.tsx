import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ConversationNav, OutlineList } from "./ConversationNav.tsx";
import { ConversationScroll } from "./ConversationScroll.tsx";

describe("conversation anchors and search", () => {
  it("renders the toolbar closed, with a search field", () => {
    const html = renderToStaticMarkup(
      <ConversationNav
        loadOutline={async () => ({ sessionId: "s", entries: [], more: false })}
        onJump={async () => "held"}
        getPositions={() => null}
        headItemId={null}
      />,
    );
    expect(html).toContain("My messages");
    expect(html).toContain("↑ Prev");
    expect(html).toContain("↓ Next");
    expect(html).toContain('aria-label="Search the conversation"');
    expect(html).not.toContain("outline-panel");
  });

  it("lists entries with their text, or says nothing was found", () => {
    const entry = { itemId: "m1:0", kind: "user_text" as const, at: null, text: "hello <b>" };
    const list = renderToStaticMarkup(
      <OutlineList entries={[entry]} more={true} emptyText="Nothing found." onPick={() => {}} />,
    );
    expect(list).toContain("hello &lt;b&gt;");
    expect(list).toContain("More matches exist");
    expect(
      renderToStaticMarkup(
        <OutlineList entries={[]} more={false} emptyText="Nothing found." onPick={() => {}} />,
      ),
    ).toContain("Nothing found.");
  });

  it("renders the scroll area around its children, without the new-messages button", () => {
    const html = renderToStaticMarkup(
      <ConversationScroll items={[{ itemId: "a" }]}>
        <p>child</p>
      </ConversationScroll>,
    );
    expect(html).toContain("conversation-scroll");
    expect(html).toContain("<p>child</p>");
    expect(html).not.toContain("New messages");
  });
});
