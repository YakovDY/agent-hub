import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { t } from "../i18n/uk.ts";
import { SETTING_FIELDS, SETTING_KEYS } from "../meadow-settings/schema.ts";
import { committedValue, MeadowSettings, parseField, typedValue } from "./MeadowSettings.tsx";

describe("Meadow settings section (R10)", () => {
  const html = renderToStaticMarkup(<MeadowSettings />);

  it("shows the heading and one labelled number input per setting with its bounds", () => {
    expect(html).toContain(`<h2>${t("meadowSettings.heading")}</h2>`);
    expect(html.match(/type="number"/g)).toHaveLength(SETTING_KEYS.length - 1);
    for (const key of SETTING_KEYS.filter((k) => k !== "sidebarSide")) {
      const f = SETTING_FIELDS[key];
      const input = new RegExp(`<input[^>]*id="meadow-setting-${key}"[^>]*>`).exec(html)?.[0];
      expect(input, key).toBeDefined();
      expect(input).toContain(`min="${f.min}"`);
      expect(input).toContain(`max="${f.max}"`);
      expect(input).toContain(`step="${f.step}"`);
      expect(input).toContain(`value="${f.default}"`);
      expect(html).toContain(`for="meadow-setting-${key}"`);
    }
    expect(html).toContain(t("meadowSettings.reset"));
  });

  it("offers the sidebar side as a left / right choice, left by default (FB-39)", () => {
    const select = /<select[^>]*id="meadow-setting-sidebarSide"[^>]*>[\s\S]*?<\/select>/.exec(
      html,
    )?.[0];
    expect(select).toBeDefined();
    expect(select).toContain('value="0"');
    expect(select).toContain(t("meadowSettings.sidebarSide.left"));
    expect(select).toContain(t("meadowSettings.sidebarSide.right"));
    expect(html).toContain(`>${t("meadowSettings.sidebarSide")}</label>`);
  });

  it("labels carry their unit", () => {
    expect(t("meadowSettings.moveSpeed")).toContain("пікс/с");
    expect(t("meadowSettings.translucency")).toContain("%");
  });
});

describe("field logic", () => {
  it("applies an in-bounds number while typing and waits for anything else", () => {
    expect(typedValue("moveSpeed", "25")).toBe(25);
    expect(typedValue("moveSpeed", "")).toBeNull();
    expect(typedValue("moveSpeed", "abc")).toBeNull();
    expect(typedValue("moveSpeed", "999")).toBeNull();
    expect(typedValue("subagentSpeedFactor", "1,5")).toBe(1.5);
  });

  it("clamps when the field is left: empty and non-number restore, out of bounds clamps", () => {
    expect(committedValue("moveSpeed", "25", 10)).toBe(25);
    expect(committedValue("moveSpeed", "", 25)).toBe(25);
    expect(committedValue("moveSpeed", "abc", 25)).toBe(25);
    expect(committedValue("moveSpeed", "999", 25)).toBe(60);
    expect(committedValue("moveSpeed", "-4", 25)).toBe(0);
    expect(parseField(" 3 ")).toBe(3);
  });
});
