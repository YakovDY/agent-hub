import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { t } from "../i18n/uk.ts";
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
    expect(html).toContain(t("nav.mine"));
    expect(html).toContain(t("nav.prev"));
    expect(html).toContain(t("nav.next"));
    expect(html).toContain(`aria-label="${t("nav.searchLabel")}"`);
    expect(html).not.toContain("outline-panel");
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
