/** The "Вигляд" card (FB-43): two radio groups, the previews, the roving tab stop, the keys. */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { t } from "../i18n/uk.ts";
import { meadowSettings as store } from "../meadow-settings/store.ts";
import { AppearanceSettings, radioKey } from "./AppearanceSettings.tsx";

describe("AppearanceSettings", () => {
  const html = renderToStaticMarkup(
    <AppearanceSettings initial={{ theme: "clear", mode: "system" }} />,
  );

  it("is a card headed Вигляд with the per-device note", () => {
    expect(html).toContain(`<h2>${t("settings.appearance")}</h2>`);
    expect(html).toContain(t("settings.appearanceNote"));
    expect(html).toContain('class="card settings-card"');
  });

  it("offers the three themes as a radio group with a light and a dark preview each", () => {
    const group = /<div class="theme-picker" role="radiogroup" aria-label="([^"]+)">/.exec(html);
    expect(group?.[1]).toBe(t("theme.label"));
    for (const name of ["theme.clear", "theme.contrast", "theme.warm"] as const) {
      expect(html).toContain(`<span class="tc-name">${t(name)}</span>`);
    }
    for (const theme of ["clear", "contrast", "warm"]) {
      expect(html).toContain(`tc-half theme-${theme} mode-light`);
      expect(html).toContain(`tc-half theme-${theme} mode-dark`);
    }
    expect(html.match(/role="radio"/g)).toHaveLength(6);
  });

  it("marks the chosen theme and mode, with one tab stop per group", () => {
    const radios = [...html.matchAll(/<button[^>]*role="radio"[^>]*>/g)].map((m) => m[0]);
    const checked = radios.filter((tag) => tag.includes('aria-checked="true"'));
    expect(checked.map((tag) => /data-value="(\w+)"/.exec(tag)?.[1])).toEqual(["clear", "system"]);
    expect(checked.every((tag) => tag.includes('tabindex="0"'))).toBe(true);
    const others = radios.filter((tag) => tag.includes('aria-checked="false"'));
    expect(others).toHaveLength(4);
    expect(others.every((tag) => tag.includes('tabindex="-1"'))).toBe(true);
  });

  it("offers the mode as a segmented radio group: system, light, dark", () => {
    const seg = /<div class="seg" role="radiogroup" aria-label="([^"]+)">([\s\S]*?)<\/div>/.exec(
      html,
    );
    expect(seg?.[1]).toBe(t("theme.mode"));
    const labels = [...(seg?.[2] ?? "").matchAll(/<button[^>]*>([^<]+)<\/button>/g)].map(
      (m) => m[1],
    );
    expect(labels).toEqual([t("theme.mode.system"), t("theme.mode.light"), t("theme.mode.dark")]);
  });

  it("reflects another stored choice", () => {
    const other = renderToStaticMarkup(
      <AppearanceSettings initial={{ theme: "warm", mode: "dark" }} />,
    );
    const checked = [...other.matchAll(/<button[^>]*aria-checked="true"[^>]*>/g)].map(
      (m) => /data-value="(\w+)"/.exec(m[0])?.[1],
    );
    expect(checked).toEqual(["warm", "dark"]);
  });
});

describe("radioKey", () => {
  it("moves with arrows, wrapping, and jumps with Home and End", () => {
    expect(radioKey("ArrowRight", 0, 3)).toBe(1);
    expect(radioKey("ArrowDown", 2, 3)).toBe(0);
    expect(radioKey("ArrowLeft", 0, 3)).toBe(2);
    expect(radioKey("ArrowUp", 1, 3)).toBe(0);
    expect(radioKey("Home", 2, 3)).toBe(0);
    expect(radioKey("End", 0, 3)).toBe(2);
  });

  it("ignores other keys and empty groups", () => {
    expect(radioKey("a", 0, 3)).toBeNull();
    expect(radioKey("Tab", 1, 3)).toBeNull();
    expect(radioKey("ArrowRight", 0, 0)).toBeNull();
  });
});

describe("AppearanceSettings sidebar side (FB-39)", () => {
  const choice = { theme: "clear", mode: "system" } as const;

  it("shows Ліворуч | Праворуч as a segmented control when given the store", () => {
    const html = renderToStaticMarkup(<AppearanceSettings initial={choice} sidebarStore={store} />);
    const seg = new RegExp(
      `<div class="seg" role="radiogroup" aria-label="${t("meadowSettings.sidebarSide")}">([\\s\\S]*?)</div>`,
    ).exec(html);
    expect(seg).not.toBeNull();
    const labels = [...(seg?.[1] ?? "").matchAll(/<button[^>]*>([^<]+)<\/button>/g)].map(
      (m) => m[1],
    );
    expect(labels).toEqual([
      t("meadowSettings.sidebarSide.left"),
      t("meadowSettings.sidebarSide.right"),
    ]);
    expect(seg?.[1]).toMatch(/aria-checked="true"[^>]*data-value="left"/);
  });

  it("is absent without the store (the phone settings)", () => {
    const html = renderToStaticMarkup(<AppearanceSettings initial={choice} />);
    expect(html).not.toContain(t("meadowSettings.sidebarSide"));
  });
});

describe("AppearanceSettings meadow switch (FB-46)", () => {
  const choice = { theme: "clear", mode: "system" } as const;

  it("shows Увімкнено | Вимкнено for the meadow, on by default, when given the store", () => {
    const html = renderToStaticMarkup(<AppearanceSettings initial={choice} sidebarStore={store} />);
    expect(html).toContain(t("meadowSettings.meadowOn"));
    expect(html).toContain(t("meadowSettings.meadowOn.on"));
    expect(html).toContain(t("meadowSettings.meadowOn.off"));
    expect(html).toMatch(/aria-checked="true"[^>]*data-value="on"/);
  });

  it("is absent on the phone, which never shows the meadow", () => {
    const html = renderToStaticMarkup(<AppearanceSettings initial={choice} />);
    expect(html).not.toContain(t("meadowSettings.meadowOn"));
  });
});
