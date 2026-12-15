import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { t } from "../i18n/uk.ts";
import { ComposerIconButton, SteerControls } from "./ConversationPage.tsx";

const noop = async () => {};

/** The opening tag of the button with this accessible name. */
function tag(html: string, name: string): string {
  const match = new RegExp(`<button[^>]*aria-label="${name}"[^>]*>`).exec(html);
  if (!match) throw new Error(`no button named ${name}`);
  return match[0];
}

describe("composer icon buttons (FB-75)", () => {
  it("names each control for screen readers and the tooltip, with no visible text", () => {
    const steer = { message: true, interrupt: true, stop: true, continue: false, reason: null };
    const html = renderToStaticMarkup(
      <SteerControls
        session={{ steer }}
        sessionId="s"
        onSend={noop}
        onInterrupt={noop}
        onStop={noop}
      />,
    );
    for (const name of [t("composer.send"), t("composer.interrupt"), t("composer.stop")]) {
      const button = tag(html, name);
      expect(button).toContain(`data-tip="${name}"`);
      expect(button).toContain("icon-btn has-tip");
      expect(html).not.toContain(`>${name}</button>`);
    }
    expect(tag(html, t("composer.send"))).toContain('type="submit"');
    expect(tag(html, t("composer.interrupt"))).toContain('type="button"');
    expect(tag(html, t("attach.button"))).toContain("attach-button has-tip tip-start");
    // Order on the row: paperclip, then Interrupt, Stop and Send (the primary) last.
    const order = [...html.matchAll(/aria-label="([^"]+)"/g)].map((m) => m[1]);
    const row = order.filter((name) =>
      [
        t("attach.button"),
        t("composer.interrupt"),
        t("composer.stop"),
        t("composer.send"),
      ].includes(name as string),
    );
    expect(row).toEqual([
      t("attach.button"),
      t("composer.interrupt"),
      t("composer.stop"),
      t("composer.send"),
    ]);
  });

  it("keeps a disabled button's reason in its tooltip and description", () => {
    const html = renderToStaticMarkup(
      <ComposerIconButton kind="interrupt" label="Перервати" disabled reason="Агент не працює" />,
    );
    expect(html).toContain('aria-label="Перервати"');
    expect(html).toContain('data-tip="Перервати · Агент не працює"');
    expect(html).toContain('aria-description="Агент не працює"');
    expect(html).toContain("disabled");
    expect(html).toContain('aria-hidden="true"');
    const on = renderToStaticMarkup(
      <ComposerIconButton kind="stop" label="Зупинити" disabled={false} reason="x" />,
    );
    expect(on).toContain('data-tip="Зупинити"');
    expect(on).not.toContain("aria-description");
  });

  it("names the button Continue for a resting session", () => {
    const steer = { message: false, interrupt: false, stop: false, continue: true, reason: null };
    const html = renderToStaticMarkup(
      <SteerControls
        session={{ steer }}
        onSend={noop}
        onInterrupt={noop}
        onStop={noop}
        onContinue={noop}
      />,
    );
    expect(tag(html, t("composer.continue"))).toContain('type="submit"');
  });
});
