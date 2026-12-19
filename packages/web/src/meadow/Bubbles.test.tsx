import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ApiError } from "../api/client.ts";
import { t } from "../i18n/uk.ts";
import { LEGACY_PROVIDER, providerText } from "../providers/capabilities.ts";
import { Bubbles, bubbleText } from "./Bubbles.tsx";
import type { BubbleView } from "./model/prompt.ts";

const view = (over: Partial<BubbleView> = {}): BubbleView => ({
  key: "s:s1",
  target: { sessionId: "s1", agentId: null },
  kind: "pending",
  command: "message",
  title: null,
  until: 3000,
  secondsLeft: 0,
  error: null,
  reason: null,
  ...over,
});

describe("meadow bubbles (AD-92, AD-97)", () => {
  it("a pending send has the question, a cancel button and the bar, in a live region", () => {
    const html = renderToStaticMarkup(
      <Bubbles bubbles={[{ view: view(), x: 10, y: 20 }]} onCancel={() => {}} />,
    );
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain(t("meadow.bubble.ask"));
    expect(html).toMatch(/<button type="button"[^>]*>Скасувати<\/button>/);
    expect(html).toContain("meadow-bubble-bar");
    expect(html).toContain("left:10px");
  });

  it("an empty queue still renders the live region", () => {
    expect(renderToStaticMarkup(<Bubbles bubbles={[]} onCancel={() => {}} />)).toContain(
      'aria-live="polite"',
    );
  });

  it("every state reads from the string module, with the core's code on a failure", () => {
    expect(bubbleText(view({ command: "continue", title: "Звіт" }))).toBe("Розбудити «Звіт»?");
    expect(bubbleText(view({ kind: "sending" }))).toBe(t("meadow.bubble.sending"));
    expect(bubbleText(view({ kind: "sending", command: "continue" }))).toBe(
      t("meadow.bubble.waking"),
    );
    expect(bubbleText(view({ kind: "asked" }))).toBe("Запитано");
    expect(bubbleText(view({ kind: "cooldown", secondsLeft: 42 }))).toContain("42");
    expect(bubbleText(view({ kind: "changed" }))).toBe(t("meadow.bubble.changed"));
    expect(bubbleText(view({ kind: "refused", reason: { kind: "phpstorm", code: null } }))).toBe(
      providerText(LEGACY_PROVIDER, "refuse.asleep_elsewhere"),
    );
    expect(
      bubbleText(view({ kind: "failed", error: new ApiError(409, "channel_busy", "busy") })),
    ).toContain("channel_busy");
    expect(
      bubbleText(view({ kind: "refused", reason: { kind: "steer", code: "not_live" } })),
    ).toContain(t("errors.steerReason.not_live"));
    // 2026-12-19: a refusal with words shows no code (was: toContain("not_live")).
    expect(
      bubbleText(view({ kind: "refused", reason: { kind: "steer", code: "not_live" } })),
    ).not.toContain("not_live");
  });

  it("only a pending send has a cancel button", () => {
    const html = renderToStaticMarkup(
      <Bubbles bubbles={[{ view: view({ kind: "asked" }), x: 0, y: 0 }]} onCancel={() => {}} />,
    );
    expect(html).not.toContain("<button");
  });
});
