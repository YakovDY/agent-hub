import type { Session } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionModelChip } from "./SessionModelChip.tsx";

const model = { value: "claude-opus-5-5", displayName: "Opus 5.5" };

function chip(
  steer: Record<string, unknown>,
  extra: Partial<Parameters<typeof SessionModelChip>[0]> = {},
  session: Partial<Session> = {},
) {
  return renderToStaticMarkup(
    <SessionModelChip
      session={
        {
          sessionId: "s1",
          projectId: "prj",
          steer: { message: true, interrupt: true, continue: false, stop: true, ...steer },
          model,
          effort: "high",
          effortSource: "default",
          ...session,
        } as never
      }
      canContinue={false}
      onContinueChoice={() => {}}
      onApplied={() => {}}
      onError={() => {}}
      {...extra}
    />,
  );
}

describe("SessionModelChip", () => {
  // FB-102: the shortcut follows the device's keyboard.
  beforeEach(() => vi.stubGlobal("navigator", { platform: "MacIntel" }));
  afterEach(() => vi.unstubAllGlobals());

  it("names Alt+M on Windows", () => {
    vi.stubGlobal("navigator", { userAgentData: { platform: "Windows" } });
    const html = chip({ model: true, effort: true });
    expect(html).toContain("(Alt+M)");
    expect(html).not.toContain("⌥");
  });

  it("is a ghost chip with caret and a dialog popup for a hosted session", () => {
    const html = chip({ model: true, effort: true });
    expect(html).toContain("chipbtn");
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain("▾");
    expect(html).toContain("Opus 5.5");
    expect(html).toContain("(⌥M)");
    expect(html).toContain("picker-chip");
  });

  it("is muted while default and shows the chosen value in full", () => {
    expect(chip({ model: true, effort: true })).not.toContain("chosen");
    const chosen = chip(
      { model: true, effort: true },
      {},
      {
        model: { value: "sonnet", displayName: "Sonnet 5.5" },
        effort: "low",
        effortSource: "chosen",
      },
    );
    expect(chosen).toContain("chipbtn chosen");
    expect(chosen).toContain("низьке");
  });

  it("is read-only with the reason, no caret and no popup (terminal / PhpStorm without set_model)", () => {
    const html = chip({ model: false, effort: false, settingsReason: "terminal_session" });
    expect(html).toContain("chipbtn ro");
    expect(html).not.toContain("▾");
    expect(html).not.toContain("aria-haspopup");
    expect(html).toContain("Модель цієї сесії змінюють у терміналі");
    expect(html).toContain("лише перегляд");
    const phpstorm = chip({ model: false, effort: false, settingsReason: "plugin_no_set_model" });
    expect(phpstorm).toContain("змінюють у PhpStorm");
  });

  it("is hidden when read-only and the model is unknown", () => {
    expect(chip({ model: false, effort: false }, {}, { model: null })).toBe("");
  });

  it("offers a resting session the chip with the continue hint wired", () => {
    const html = chip(
      { message: false, interrupt: false, stop: false, continue: true, model: false },
      { canContinue: true },
    );
    expect(html).toContain('aria-haspopup="dialog"');
  });

  it("drops the shortcut hint on the phone", () => {
    const html = chip({ model: true, effort: true }, { phone: true });
    expect(html).not.toContain("⌥M");
  });
});
