/**
 * FB-81 D: the phone settings carry the Проєкти card (no slime shapes, no meadow card).
 */
import { readFileSync } from "node:fs";
import type { Project } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { t } from "../i18n/uk.ts";
import { ProjectsSettings } from "../pages/ProjectsSettings.tsx";
import { PhoneSettings } from "./PhoneSettings.tsx";

const T = "2026-12-15T09:40:00.000Z";
const project: Project = {
  projectId: "prj_01HZZZZZZZZZZZZZZZZZZZZZZZ",
  name: "ExampleShop-Long-Project-Name-For-Wrapping",
  rootPath: "/Users/someone/Projects/ExampleShop",
  color: "#0090FF",
  active: true,
  shape: "dome",
  ignoredFolders: ["vendor/**/tests"],
  sleepSweepMs: 86_400_000,
  groupAsleep: true,
  createdAt: T,
  updatedAt: T,
};

vi.mock("../app-state.ts", async (original) => ({
  ...(await original<typeof import("../app-state.ts")>()),
  useRoster: () => ({ projects: [project], sessions: [], phase: "live" }),
  useSession: () => ({ status: "signed-out" }),
  useAlertsNote: () => null,
}));

vi.mock("./link-health.ts", async (original) => ({
  ...(await original<typeof import("./link-health.ts")>()),
  useLink: () => ({ live: true, banner: null }),
}));

describe("phone settings (FB-81)", () => {
  const html = renderToStaticMarkup(<PhoneSettings />);

  it("has the Проєкти card with the project row, its idle settings and the register form", () => {
    expect(html).toContain(`aria-label="${t("projects.heading")}"`);
    expect(html).toContain(project.name);
    expect(html).toContain(t("projects.edit"));
    expect(html).toContain(t("idle.summary"));
    expect(html).toContain("vendor/**/tests");
    expect(html).toContain(t("idle.folders.patternHint"));
    expect(html).toContain(t("projects.registerHeading"));
  });

  it("leaves the meadow out: no slime shapes and no meadow settings card", () => {
    expect(html).not.toContain('class="shapes"');
    expect(html).not.toContain(t("meadowSettings.heading"));
  });
});

describe("projects card shapes switch", () => {
  it("shows the shape picker on the desktop and drops it with shapes={false}", () => {
    expect(renderToStaticMarkup(<ProjectsSettings />)).toContain('class="shapes"');
    expect(renderToStaticMarkup(<ProjectsSettings shapes={false} />)).not.toContain(
      'class="shapes"',
    );
  });
});

describe("phone.css for the projects card", () => {
  const css = readFileSync(new URL("./phone.css", import.meta.url), "utf8");

  it("gives the colour picker a 44 px hue strip and the panel's width", () => {
    expect(css).toMatch(/\.phone \.advanced-colour \.react-colorful__hue \{\s*flex: 0 0 44px;/);
    expect(css).toMatch(/\.phone \.advanced-colour \.react-colorful \{\s*width: 100%;/);
  });

  it("lets a long project name wrap instead of cutting it", () => {
    expect(css).toMatch(/\.phone \.project-name \{[^}]*white-space: normal;/);
  });
});
