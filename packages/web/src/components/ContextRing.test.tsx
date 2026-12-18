/** FB-49 P11: the context ring: hidden without a value, exact vs approximate, tone, popover rows. */
import type { SessionContext } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { WebProvider } from "../providers/capabilities.ts";
import { FULL_INFO } from "../testing/provider-fixtures.ts";
import { ContextPanel, ContextRing } from "./ContextRing.tsx";
import { contextTone, formatTokens, percentText, ringDash, tooltipText } from "./context-model.ts";

const AT = "2026-12-18T10:00:00.000Z";
const exact: SessionContext = {
  usedTokens: 49200,
  limitTokens: 200000,
  pct: 24.6,
  approximate: false,
  at: AT,
};
const approx: SessionContext = { ...exact, approximate: true };

const withCategories = {
  ...FULL_INFO,
  legacy: false,
  capabilities: { ...FULL_INFO.capabilities, context: { categories: true } },
};
const without = { ...FULL_INFO, legacy: false, capabilities: { sessions: true as const } };

function ring(context: SessionContext | null | undefined, provider: WebProvider = withCategories) {
  return renderToStaticMarkup(<ContextRing provider={provider} sessionId="s1" context={context} />);
}

describe("ContextRing", () => {
  it("draws nothing without a context", () => {
    expect(ring(null)).toBe("");
    expect(ring(undefined)).toBe("");
  });

  it("an exact value with the breakdown is a button with the percent, tooltip and aria label", () => {
    const html = ring(exact);
    expect(html).toContain("<button");
    expect(html).toContain("ctx-btn");
    expect(html).toContain("25%");
    expect(html).toContain(`title="${formatTokens(49200)} з ${formatTokens(200000)} токенів"`);
    expect(html).toContain('aria-label="Контекст: 25%, ');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("style=");
  });

  it("an estimate is plain text with ≈ and the log note, not clickable", () => {
    const html = ring(approx);
    expect(html).not.toContain("<button");
    expect(html).toContain("≈25%");
    expect(html).toContain("оцінка з журналу");
  });

  it("an exact value without the breakdown capability is plain text", () => {
    const html = ring(exact, without);
    expect(html).not.toContain("<button");
    expect(html).toContain("25%");
  });

  it("picks the tone by the percent", () => {
    expect(contextTone(69.9)).toBe("normal");
    expect(contextTone(70)).toBe("warn");
    expect(contextTone(89.9)).toBe("warn");
    expect(contextTone(90)).toBe("critical");
    expect(ring({ ...exact, pct: 72 })).toContain("tone-warn");
    expect(ring({ ...exact, pct: 95 })).toContain("tone-critical");
    expect(ring({ ...exact, pct: 10 })).toContain("tone-normal");
  });
});

describe("context model", () => {
  it("words the percent and the tooltip", () => {
    expect(percentText(exact)).toBe("25%");
    expect(percentText(approx)).toBe("≈25%");
    expect(tooltipText(approx)).toContain("оцінка з журналу");
    expect(tooltipText(exact)).not.toContain("оцінка");
  });
  it("sizes the arc by the percent, clamped", () => {
    expect(ringDash(0)).toMatch(/^0\.00 /);
    expect(ringDash(150)).toBe(ringDash(100));
    const [filled, whole] = ringDash(50).split(" ").map(Number) as [number, number];
    expect(filled).toBeCloseTo(whole / 2, 1);
  });
});

describe("ContextPanel", () => {
  const detail = {
    categories: [
      { id: "messages", label: "Повідомлення", tokens: 30000, kind: "used" as const },
      { id: "free_space", label: "Вільно", tokens: 150000, kind: "free" as const },
    ],
  };
  it("lists the rows with bars against the window and mutes free rows", () => {
    const html = renderToStaticMarkup(
      <ContextPanel context={exact} breakdown={{ status: "ready", detail }} />,
    );
    expect(html).toContain("Контекст");
    expect(html).toContain("Повідомлення");
    expect(html).toContain('max="200000"');
    expect(html).toContain("kind-free");
    expect(html).toContain("kind-used");
  });
  it("says so when the breakdown failed", () => {
    const html = renderToStaticMarkup(
      <ContextPanel context={exact} breakdown={{ status: "failed" }} />,
    );
    expect(html).toContain("Розбивка зараз недоступна");
    expect(html).not.toContain("<progress");
  });
});
