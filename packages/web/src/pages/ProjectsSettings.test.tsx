import { SLIME_SHAPES } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { t } from "../i18n/uk.ts";
import { ShapePicker } from "./ProjectsSettings.tsx";

describe("shape picker (E05, AD-93)", () => {
  const html = renderToStaticMarkup(
    <ShapePicker value="cube" onChange={() => {}} color="#0090FF" label="Форма проєкту" />,
  );

  it("shows four buttons with their names, and only the current one pressed", () => {
    const buttons = [...html.matchAll(/<button[^>]*>/g)].map((m) => m[0]);
    expect(buttons).toHaveLength(SLIME_SHAPES.length);
    for (const shape of SLIME_SHAPES) {
      const button = buttons.find((b) => b.includes(`data-shape="${shape}"`)) as string;
      expect(button, shape).toBeDefined();
      expect(button.includes('aria-pressed="true"'), shape).toBe(shape === "cube");
    }
    for (const name of ["Купол", "Крапля", "Желейний кубик", "Вухатий"]) {
      expect(html).toContain(name);
    }
    expect(t("projects.shape.dome")).toBe("Купол");
    expect(html).toContain("<legend>Форма проєкту</legend>");
  });

  it("has no preview until the art module has loaded: names only", () => {
    expect(html).not.toContain("<canvas");
  });
});
