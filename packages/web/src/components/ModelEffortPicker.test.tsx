import type { ProjectModels } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ModelEffortPicker } from "./ModelEffortPicker.tsx";

const MODELS: ProjectModels = {
  source: "listing",
  fetchedAt: "2026-12-15T10:00:00.000Z",
  defaultEffort: "high",
  models: [
    { value: "opus", displayName: "Opus 5.5", isDefault: true, effortLevels: ["low", "high"] },
  ],
};

const render = (props: Partial<Parameters<typeof ModelEffortPicker>[0]> = {}) =>
  renderToStaticMarkup(
    <ModelEffortPicker
      models={MODELS}
      value={{ model: "", effort: "" }}
      onChange={() => {}}
      {...props}
    />,
  );

describe("ModelEffortPicker trigger", () => {
  it("is a dialog-opening button named with value and default", () => {
    const html = render();
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("Модель і зусилля: Opus 5.5 · високе, типово для проєкту");
  });

  it("read-only has no popup attributes, no caret and says so", () => {
    const html = render({ readOnly: true });
    expect(html).not.toContain("aria-haspopup");
    expect(html).not.toContain("option-caret");
    expect(html).toContain("лише перегляд");
  });

  it("disabled disables the button", () => {
    expect(render({ disabled: true })).toMatch(/<button[^>]*disabled/);
  });
});
