import { SLIME_SHAPES } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { t } from "../i18n/uk.ts";
import { ProjectItem, RegisterForm, ShapePicker } from "./ProjectsSettings.tsx";

vi.mock("../app-state.ts", () => ({
  useRoster: () => ({ coreOs: "macos", epoch: "ep", providers: null }),
  useSession: () => ({ status: "ready" }),
}));

describe("project row (FB-41)", () => {
  const path = "/Users/someone/Projects/a-very-long-client-project-name/packages/web";
  const html = renderToStaticMarkup(
    <ProjectItem
      project={{
        projectId: "prj_01HZZZZZZZZZZZZZZZZZZZZZZZ",
        name: "Client site",
        rootPath: path,
        color: "#0090FF",
        active: true,
        shape: "dome",
        ignoredFolders: [],
        sleepSweepMs: 86_400_000,
        groupAsleep: true,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      }}
    />,
  );

  it("puts the name and the actions on the first line and the full path on the second", () => {
    const line = html.indexOf('class="project-line"');
    const pathAt = html.indexOf('class="muted small path"');
    expect(line).toBeGreaterThan(-1);
    expect(pathAt).toBeGreaterThan(line);
    for (const text of [
      "Client site",
      t("projects.active"),
      t("projects.edit"),
      t("projects.remove"),
    ]) {
      const at = html.indexOf(text);
      expect(at, text).toBeGreaterThan(line);
      expect(at, text).toBeLessThan(pathAt);
    }
  });

  it("keeps the whole path in the title for the ellipsis", () => {
    expect(html).toContain(`title="${path}"`);
    expect(html).toContain(`>${path}</div>`);
  });
});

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

describe("advanced project colour (FB-71)", () => {
  it("keeps the picker closed until the editor and the toggle are opened", () => {
    const html = renderToStaticMarkup(
      <ProjectItem
        project={{
          projectId: "prj_01HZZZZZZZZZZZZZZZZZZZZZZZ",
          name: "Site",
          rootPath: "/x",
          color: "#0090FF",
          active: true,
          shape: "dome",
          ignoredFolders: [],
          sleepSweepMs: null,
          groupAsleep: true,
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z",
        }}
      />,
    );
    expect(html).not.toContain("react-colorful");
    expect(html).not.toContain(t("projects.advancedColour"));
  });
});

describe("custom colour at registration (FB-114)", () => {
  const html = renderToStaticMarkup(<RegisterForm shapes />);

  it("has the multicoloured swatch in the row, closed and with auto selected", () => {
    const swatch = /<button[^>]*class="swatch custom"[^>]*>/.exec(html)?.[0] ?? "";
    expect(swatch).toContain(`aria-label="${t("projects.advancedColour")}"`);
    expect(swatch).toContain('aria-expanded="false"');
    expect(swatch).toContain('aria-pressed="false"');
    expect(html).not.toContain("react-colorful");
  });
});
