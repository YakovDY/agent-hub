import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { t } from "../i18n/uk.ts";
import { ConversationSkeleton } from "./ConversationSkeleton.tsx";

const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");

describe("ConversationSkeleton (FB-124)", () => {
  it("keeps the word for screen readers and hides the shapes from them", () => {
    const html = renderToStaticMarkup(<ConversationSkeleton />);
    expect(html).toContain('role="status"');
    expect(html).toContain(`<span class="visually-hidden">${t("common.loading")}</span>`);
    expect(html).toContain('class="conversation-skeleton" aria-hidden="true"');
  });

  it("shows the shapes at the bottom, after a delay, without movement", () => {
    const rule = css.match(/\n\.conversation-skeleton \{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toMatch(/bottom: 0/);
    expect(rule).toMatch(/animation: conversation-skeleton-wait 1ms 200ms backwards/);
    // The delay is a change of visibility only.
    expect(css).toMatch(
      /@keyframes conversation-skeleton-wait \{\s*from \{\s*visibility: hidden;\s*\}\s*\}/,
    );
  });
});
