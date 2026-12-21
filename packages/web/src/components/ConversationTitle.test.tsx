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

  it("FB-91: puts the usage chip on the crumb line, left of the status; alone it sits at the right", () => {
    const both = renderToStaticMarkup(
      <ConversationTitle
        title="T"
        projectName="Shop"
        usage={<button type="button">USAGE</button>}
        status={<span>STATUS</span>}
      />,
    );
    const tools = both.slice(both.indexOf("conversation-crumb-tools"));
    expect(tools.indexOf("USAGE")).toBeLessThan(tools.indexOf("STATUS"));
    expect(both.indexOf("conversation-crumb-name")).toBeLessThan(both.indexOf("USAGE"));
    const alone = renderToStaticMarkup(
      <ConversationTitle
        title="T"
        projectName="Shop"
        usage={<button type="button">USAGE</button>}
      />,
    );
    expect(alone).toContain("conversation-crumb-tools");
    expect(alone).toContain("USAGE");
  });

  it("FB-91: draws no tools box without a usage chip or a status (no empty gap)", () => {
    const html = renderToStaticMarkup(<ConversationTitle title="T" projectName="Shop" />);
    expect(html).not.toContain("conversation-crumb-tools");
    const noData = renderToStaticMarkup(
      <ConversationTitle title="T" projectName="Shop" usage={null} />,
    );
    expect(noData).not.toContain("conversation-crumb-tools");
  });

  it("FB-91: the main conversation of both layouts passes the indicator, a subagent trace not", () => {
    const desktop = readFileSync(new URL("../pages/ConversationPage.tsx", import.meta.url), "utf8");
    expect(desktop).toMatch(/usage=\{\s*agentId === null \? <UsageIndicator/);
    const phone = readFileSync(new URL("../phone/PhoneConversation.tsx", import.meta.url), "utf8");
    expect(phone).toContain("usage={<UsageIndicator");
  });

  it("FB-91: the composer row no longer renders the indicator", () => {
    const source = readFileSync(new URL("../pages/ConversationPage.tsx", import.meta.url), "utf8");
    const steer = source.slice(source.indexOf("export function SteerControls"));
    const end = steer.indexOf("\nexport ", 10);
    expect(steer.slice(0, end === -1 ? undefined : end)).not.toContain("<UsageIndicator");
  });

  it("FB-91: the battery and status are centred in a box one crumb line high", () => {
    const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
    const block = (selector: string) =>
      css.slice(css.indexOf(`\n${selector} {`), css.indexOf("}", css.indexOf(`\n${selector} {`)));
    expect(block(".conversation-crumb-tools")).toContain("align-items: center");
    expect(block(".conversation-crumb-tools")).toContain("height: 1.2em");
  });

  it("FB-101: the tools box stays at the right with or without a project name", () => {
    const html = renderToStaticMarkup(
      <ConversationTitle
        title="T"
        usage={<button type="button">USAGE</button>}
        status={<i>S</i>}
      />,
    );
    expect(html).toContain("conversation-crumb-tools");
    expect(html).not.toContain("conversation-crumb-name");
    const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.conversation-crumb-tools \{[^}]*margin-left: auto/);
  });

  it("FB-101: both layouts take the header's project and title from the page data", () => {
    for (const file of ["../pages/ConversationPage.tsx", "../phone/PhoneConversation.tsx"]) {
      const source = readFileSync(new URL(file, import.meta.url), "utf8");
      expect(source).toContain("headerSource(sessionId, rosterSession, state.session, projects)");
      expect(source).toContain("getComposerCommands(");
    }
  });
});
