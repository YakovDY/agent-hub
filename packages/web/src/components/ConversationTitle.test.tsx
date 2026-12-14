/** FB-61: the conversation header names the project above the title (main, subagent, phone). */
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { t } from "../i18n/uk.ts";
import { ConversationTitle } from "./ConversationTitle.tsx";

describe("ConversationTitle", () => {
  it("shows the project colour mark and name above the session title", () => {
    const html = renderToStaticMarkup(
      <ConversationTitle title="Fix login" projectName="Shop" projectColor="#ff8800" />,
    );
    expect(html).toContain("--project-color:#ff8800");
    expect(html).toContain('<span class="conversation-crumb-name">Shop</span>');
    expect(html).toContain('<h2 title="Fix login">Fix login</h2>');
    expect(html.indexOf("Shop")).toBeLessThan(html.indexOf("<h2"));
  });

  it("reads project, session, subagent for a subagent trace", () => {
    const title = `Fix login${t("conversation.subagentHeading", { id: "abcd1234" })}`;
    const html = renderToStaticMarkup(
      <ConversationTitle title={title} projectName="Shop" projectColor="#ff8800" />,
    );
    expect(html).toContain(">Shop</span>");
    expect(html).toContain("Fix login › субагент abcd1234</h2>");
  });

  it("omits the project line when the project is unknown", () => {
    const html = renderToStaticMarkup(<ConversationTitle title="abcd1234" />);
    expect(html).not.toContain("conversation-crumb");
    expect(html).toContain("<h2");
  });

  it("is the header title of both the desktop and the phone conversation", () => {
    for (const file of ["../pages/ConversationPage.tsx", "../phone/PhoneConversation.tsx"]) {
      const source = readFileSync(new URL(file, import.meta.url), "utf8");
      expect(source).toContain("<ConversationTitle");
      expect(source).toContain("projectColor={project?.color}");
    }
  });
});
