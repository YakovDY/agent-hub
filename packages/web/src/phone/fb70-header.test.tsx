/** FB-70 S4 and S7: the chat header's rows (desktop and phone) and the rules behind them. */
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ConversationNav } from "../components/ConversationNav.tsx";
import { ConversationTitle } from "../components/ConversationTitle.tsx";
import { t } from "../i18n/uk.ts";
import { ConversationStatus, RenameItem } from "../pages/ConversationPage.tsx";

const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
const phoneCss = readFileSync(new URL("./phone.css", import.meta.url), "utf8");

function nav(props: Partial<Parameters<typeof ConversationNav>[0]>) {
  return renderToStaticMarkup(
    <ConversationNav
      extra={null}
      loadOutline={async () => ({ entries: [], more: false }) as never}
      onJump={async () => "held"}
      getPositions={() => null}
      headItemId={null}
      {...props}
    />,
  );
}

describe("desktop header (S4)", () => {
  it("puts the tabs first in row 2, before the steps and the tools toggle", () => {
    const html = nav({ start: <div role="tablist">tabs</div> });
    const bar = html.indexOf("conversation-nav-bar");
    expect(html.indexOf('role="tablist"')).toBeGreaterThan(bar);
    expect(html.indexOf('role="tablist"')).toBeLessThan(html.indexOf('class="btn-group"'));
    expect(html.indexOf('class="btn-group"')).toBeLessThan(html.indexOf('class="nav-tools"'));
  });

  it("puts the short status chip on the crumb line, in full only in its tooltip and hidden text", () => {
    const html = renderToStaticMarkup(
      <ConversationTitle
        title="T"
        projectName="Proj"
        status={
          <ConversationStatus
            state={{ live: true, stream: { status: "active" }, truncated: false } as never}
            onReload={() => {}}
            inline
            short
          />
        }
      />,
    );
    const line = html.slice(html.indexOf("conversation-crumb-line"));
    expect(line).toContain("conversation-crumb-name");
    expect(line.indexOf("conversation-status")).toBeGreaterThan(line.indexOf("Proj"));
    expect(html).toContain(`title="${t("conversation.live")}${t("conversation.following")}"`);
    expect(html).toContain(`>${t("conversation.live")}<span class="visually-hidden">`);
  });

  it("offers Перейменувати inside the tools panel only, not in the header", () => {
    const header = renderToStaticMarkup(<ConversationTitle title="T" projectName="Proj" />);
    expect(header).not.toContain(t("rename.action"));
    const panel = nav({ extra: <RenameItem onRename={() => {}} /> });
    expect(panel.slice(panel.indexOf("conversation-nav-open"))).toContain(t("rename.action"));
  });

  it("wraps the crumb, clamps the title at three lines and drops the tools label under 400 px", () => {
    expect(css).toMatch(/\.conversation-crumb-name \{[^}]*white-space: normal/);
    expect(css).toMatch(/\.conversation-head h2 \{[^}]*-webkit-line-clamp: 3/);
    expect(css).toMatch(/@container conv \(max-width: 400px\) \{[^}]*\.nav-tools-label/);
    expect(nav({})).toContain('class="nav-tools-label"');
  });
});

describe("phone header (S7)", () => {
  it("clamps the title at three lines, with the head's row 1 holding back and the title only", () => {
    expect(phoneCss).toMatch(/\.phone-conversation-head h2 \{[^}]*-webkit-line-clamp: 3/);
    expect(phoneCss).toMatch(/\.phone-conversation-head \{[^}]*flex-wrap: nowrap/);
  });

  it("shows the tools as an icon, with the label kept for screen readers", () => {
    expect(phoneCss).toMatch(/\.phone \.nav-tools-icon \{[^}]*display: inline/);
    expect(phoneCss).toMatch(/\.phone \.nav-tools-label \{[^}]*clip-path/);
  });

  it("places Interrupt between the steps and the tools toggle", () => {
    const html = nav({ actions: <button type="button">{t("composer.interrupt")}</button> });
    const at = html.indexOf(t("composer.interrupt"));
    expect(at).toBeGreaterThan(html.indexOf('class="btn-group"'));
    expect(at).toBeLessThan(html.indexOf('class="nav-tools"'));
  });
});
