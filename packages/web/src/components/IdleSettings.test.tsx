import type { Project } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { t } from "../i18n/uk.ts";
import { ProjectItem } from "../pages/ProjectsSettings.tsx";
import { CustomDuration, IdleSettings, SweepChoiceControl } from "./IdleSettings.tsx";

const T = "2026-12-10T00:00:00.000Z";
const project: Project = {
  projectId: "prj_01HZZZZZZZZZZZZZZZZZZZZZZZ",
  name: "Client site",
  rootPath: "/x/site",
  color: "#0090FF",
  active: true,
  shape: "dome",
  ignoredFolders: ["sandbox", "e2e/runs"],
  sleepSweepMs: 24 * 3_600_000,
  groupAsleep: true,
  createdAt: T,
  updatedAt: T,
};

const render = (p: Project) =>
  renderToStaticMarkup(<IdleSettings project={p} onChange={() => {}} />);

describe("the Ігнорування та сон area", () => {
  it("is a native <details> with the summary, closed by default", () => {
    const html = render(project);
    expect(html).toContain('<details class="idle-settings"><summary>Ігнорування та сон</summary>');
    expect(html).not.toContain("<details open");
  });

  it("lists the ignored folders, each with a remove button, and an add input", () => {
    const html = render(project);
    expect(html).toContain("<code>sandbox</code>");
    expect(html).toContain("<code>e2e/runs</code>");
    expect(html).toContain(`aria-label="${t("idle.folders.remove", { folder: "sandbox" })}"`);
    expect(html).toContain('name="ignored-folder"');
    expect(html).toContain(t("idle.folders.add"));
    expect(render({ ...project, ignoredFolders: [] })).toContain(t("idle.folders.none"));
  });

  it("shows the pattern hint under the field (FB-66)", () => {
    expect(render(project)).toContain(t("idle.folders.patternHint"));
    expect(t("idle.folders.wouldHide", { n: 3 })).toBe("сховає 3 сесії");
    expect(t("idle.folders.wouldHide", { n: 5 })).toBe("сховає 5 сесій");
  });

  it("offers 2 год / 12 год / 24 год / Ніколи / Власний час with the stored one checked", () => {
    const html = render(project);
    for (const text of ["2 год", "12 год", "24 год", "Ніколи", "Власний час"]) {
      expect(html).toContain(`>${text}</button>`);
    }
    const checked = [
      ...html.matchAll(/<button[^>]*role="radio"[^>]*aria-checked="true"[^>]*>([^<]*)/g),
    ];
    expect(checked.map((m) => m[1])).toEqual(["24 год"]);
    expect(html).not.toContain('name="sweep-days"');
  });

  it("checks Ніколи for null and shows the custom inputs for an off-preset value", () => {
    const never = render({ ...project, sleepSweepMs: null });
    expect(never).toMatch(/aria-checked="true"[^>]*>Ніколи/);
    const custom = render({ ...project, sleepSweepMs: 26 * 3_600_000 + 30 * 60_000 });
    expect(custom).toMatch(/aria-checked="true"[^>]*>Власний час/);
    expect(custom).toContain('name="sweep-days"');
    expect(custom).toContain('name="sweep-hours"');
    expect(custom).toContain('name="sweep-minutes"');
    // 26 h 30 min = 1 d 2 h 30 min.
    expect(custom).toMatch(/name="sweep-days"[^>]*value="1"/);
    expect(custom).toMatch(/name="sweep-hours"[^>]*value="2"/);
    expect(custom).toMatch(/name="sweep-minutes"[^>]*value="30"/);
  });

  it("has the Групувати сплячі switch reflecting the project", () => {
    expect(render(project)).toMatch(/role="switch"[^>]*aria-checked="true"/);
    expect(render({ ...project, groupAsleep: false })).toMatch(
      /role="switch"[^>]*aria-checked="false"/,
    );
    expect(render(project)).toContain(t("idle.group"));
  });

  it("is part of every project row in Settings → Проєкти", () => {
    const html = renderToStaticMarkup(<ProjectItem project={project} />);
    expect(html).toContain("Ігнорування та сон");
  });
});

describe("custom duration inputs", () => {
  it("shows days, hours and minutes with their units and the range", () => {
    const html = renderToStaticMarkup(<CustomDuration ms={90 * 60_000} onCommit={() => {}} />);
    expect(html).toContain("днів");
    expect(html).toContain("год");
    expect(html).toContain("хв");
    expect(html).toContain(t("idle.sweep.range"));
    expect(html).toMatch(/name="sweep-minutes"[^>]*value="30"/);
  });

  it("SweepChoiceControl is a radiogroup named by its heading", () => {
    const html = renderToStaticMarkup(<SweepChoiceControl value={null} onChange={() => {}} />);
    expect(html).toContain(`role="radiogroup" aria-label="${t("idle.sweep.heading")}"`);
  });
});
