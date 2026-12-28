import { PALETTE } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { t } from "../i18n/uk.ts";
import { ColourField } from "./ColourField.tsx";

function render(value: string | null, open: boolean, save = false): string {
  return renderToStaticMarkup(
    <ColourField
      value={value}
      colour={value ?? "#0090FF"}
      open={open}
      onToggle={() => {}}
      onPick={() => {}}
      onChange={() => {}}
      {...(save ? { onCommit: () => {} } : {})}
      allowAuto={!save}
      label="Колір"
    />,
  );
}

const swatch = (html: string): string =>
  /<button[^>]*class="swatch custom"[^>]*><\/button>/.exec(html)?.[0] ?? "";

describe("colour field (FB-114)", () => {
  it("ends the swatch row with a wordless, named swatch that says whether it is open", () => {
    const html = render(null, false);
    const button = swatch(html);
    expect(button).toContain(`aria-label="${t("projects.advancedColour")}"`);
    expect(button).toContain(`title="${t("projects.advancedColour")}"`);
    expect(button).toContain('aria-expanded="false"');
    expect(html.indexOf(button)).toBeGreaterThan(html.indexOf(PALETTE.at(-1) as string));
    expect(html.indexOf(button)).toBeLessThan(html.indexOf("</fieldset>"));
    expect(html).not.toContain("react-colorful");
    expect(swatch(render(null, true))).toContain('aria-expanded="true"');
  });

  it("is the selected swatch only for a colour outside the palette", () => {
    expect(swatch(render("#123456", false))).toContain('aria-pressed="true"');
    expect(swatch(render(PALETTE[0] as string, false))).toContain('aria-pressed="false"');
    expect(swatch(render(null, false))).toContain('aria-pressed="false"');
  });

  it("shows the picker with HEX and R, G, B of the same colour", () => {
    const html = render("#0C80FF", true);
    expect(html).toContain("react-colorful");
    expect(html).toContain('value="#0C80FF"');
    for (const [index, value] of [12, 128, 255].entries()) {
      expect(html).toMatch(new RegExp(`name="rgb-${index}"[^>]*value="${value}"`));
    }
    for (const key of ["projects.redName", "projects.greenName", "projects.blueName"] as const) {
      expect(html).toContain(`aria-label="${t(key)}"`);
    }
  });

  it("has a save button only where the colour is saved at once, and no form of its own", () => {
    expect(render("#123456", true, true)).toContain(t("projects.setColour"));
    expect(render("#123456", true)).not.toContain(t("projects.setColour"));
    expect(render("#123456", true, true)).not.toContain("<form");
  });
});
