/** FB-13: "Remove all asleep" in the sidebar groups. */
import { DEFAULT_HEALTH, type Device, type Session } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { t } from "../i18n/uk.ts";
import {
  HomePage,
  hasAsleep,
  projectMenuItems,
  removeAllAsleep,
  setProjectActiveFromSidebar,
} from "./HomePage.tsx";

const T = "2026-12-01T10:00:00.000Z";
const rosterState = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("../app-state.ts", () => ({ useRoster: () => rosterState.current }));

function s(extra: Partial<Session>): Session {
  return { state: "asleep", live: false, ...extra } as Session;
}

describe("remove all asleep", () => {
  it("is offered only when the group has a not-live asleep or ended session", () => {
    expect(hasAsleep([])).toBe(false);
    expect(hasAsleep([s({ state: "idle", live: true }), s({ state: "working", live: true })])).toBe(
      false,
    );
    expect(hasAsleep([s({ state: "idle", live: true }), s({ state: "asleep" })])).toBe(true);
    expect(hasAsleep([s({ state: "ended" })])).toBe(true);
  });

  it("sends nothing when the confirm is cancelled", async () => {
    const send = vi.fn(async () => 1);
    expect(await removeAllAsleep("Shop", "prj_A", () => false, send)).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it("names the project and sends the command when confirmed", async () => {
    const send = vi.fn(async () => 1);
    const confirm = vi.fn((_message: string) => true);
    expect(await removeAllAsleep("Shop", "prj_A", confirm, send)).toBe(true);
    expect(confirm.mock.calls[0]?.[0]).toContain("Shop");
    expect(send).toHaveBeenCalledWith("prj_A");
  });
});

describe("sidebar inactive projects (FB-18)", () => {
  const project = (n: number, active: boolean) => ({
    projectId: `prj_${n}`,
    name: `Project ${n}`,
    rootPath: `/x/p${n}`,
    color: "#3E63DD",
    active,
    createdAt: T,
    updatedAt: T,
  });
  const request = (id: string, projectId: string) => ({ id, projectId });

  function render(): string {
    rosterState.current = {
      projects: [project(1, true), project(2, false), project(3, false)],
      sessions: [],
      health: DEFAULT_HEALTH,
      coreStartedAt: null,
      phase: "live",
      attention: [request("att_a", "prj_1"), request("att_b", "prj_2"), request("att_c", "prj_3")],
      subagents: [],
    };
    return renderToStaticMarkup(<HomePage device={{ name: "Mac" } as Device} />);
  }

  it("puts inactive projects in the closed section with the waiting count", () => {
    const html = render();
    const [before, section] = html.split('<details class="inactive-projects">');
    expect(before).toContain('data-project-id="prj_1"');
    expect(before).not.toContain('data-project-id="prj_2"');
    expect(section).toContain('data-project-id="prj_2"');
    expect(section).toContain('data-project-id="prj_3"');
    expect(section).toContain(t("home.inactiveSummary", { n: 2, waiting: 2 }));
  });

  it("counts only active projects in Attention (n)", () => {
    expect(render()).toContain(t("attention.heading", { n: 1 }));
  });

  it("puts the active switch in the header as a text-less toggle (FB-29)", () => {
    const html = render();
    const from = html.indexOf('<div class="group"');
    const header = html.slice(from, html.indexOf("</div>", from));
    expect(header).toContain('role="switch"');
    expect(header).toContain('aria-checked="true"');
    expect(header).toContain(`aria-label="${t("home.projectActive", { project: "Project 1" })}"`);
    // The inactive projects' section shows the switch off.
    const section = html.split('<details class="inactive-projects">')[1] ?? "";
    expect(section).toContain('aria-checked="false"');
  });

  it("gives each header one row: name, count and one split button, Launch first", () => {
    const before = render().split('<details class="inactive-projects">')[0] ?? "";
    const header = before.slice(
      before.indexOf('<div class="group"'),
      before.indexOf("</div>", before.indexOf('<div class="group"')),
    );
    expect(header).toContain('class="group-count"');
    expect(header).not.toContain('class="count"');
    expect(header).toContain(
      `<a href="/projects/prj_1/launch" class="dropbutton-primary" aria-label="${t("launch.formLabel", { project: "Project 1" })}" title="${t("home.launch")}">＋</a>`,
    );
    expect(header).toContain(`aria-label="${t("home.moreActions", { project: "Project 1" })}"`);
    // Nothing else in the header is a link; the buttons are the switch and the caret.
    expect(header.match(/<a /g)).toHaveLength(1);
    expect(header.match(/<button/g)).toHaveLength(2);
  });

  it("wraps the project name with the count inline and a tooltip of name and root path (FB-70 S3)", () => {
    const html = render();
    const from = html.indexOf('<span class="group-name"');
    const name = html.slice(from, html.indexOf("</span></span>", from));
    expect(name).toContain(
      `title="${t("home.groupTooltip", { name: "Project 1", path: "/x/p1" })}"`,
    );
    // The pill sits inside the name's flow, after the last word.
    expect(name).toMatch(/Project 1<span class="group-count"/);
    expect(html).toContain('class="dropbutton dropbutton-accent dropbutton-icon"');
  });

  it("drops the device line and right-aligns Метрики and Налаштування beside the attention link (FB-70 S5)", () => {
    const html = render();
    expect(html).not.toContain("Ви увійшли");
    expect(html).not.toContain("Mac");
    const top = html.slice(html.indexOf('<div class="home-top"'), html.indexOf("</nav>"));
    expect(top).toContain('class="attention-link"');
    expect(top.indexOf("attention-link")).toBeLessThan(top.indexOf("home-links"));
    expect(top).toContain(`href="/metrics"`);
    expect(top).toContain(`href="/settings"`);
  });

  it("orders the menu History, then Remove all asleep (no active switch in it, FB-29)", () => {
    const asleep = [{ state: "asleep", live: false }] as never;
    const items = projectMenuItems(project(1, true) as never, asleep, false, () => {});
    expect(items.map((i) => i.label)).toEqual([t("home.history"), t("home.removeAsleep")]);
    expect(items[0]?.href).toBe("/projects/prj_1/history");
    // No asleep or ended session: no "Remove all asleep".
    const quiet = projectMenuItems(project(1, true) as never, [], false, () => {});
    expect(quiet.map((i) => i.label)).toEqual([t("home.history")]);
  });

  it("runs the removal and the switch through the shared busy and error path", () => {
    const calls: string[] = [];
    const act = (run: () => Promise<unknown>, failure: (e: unknown) => string) => {
      calls.push(typeof run, typeof failure);
    };
    const asleep = [{ state: "asleep", live: false }] as never;
    const items = projectMenuItems(project(1, true) as never, asleep, false, act);
    items[1]?.onClick?.({} as never);
    setProjectActiveFromSidebar(project(1, true) as never, false, act);
    expect(calls).toEqual(["function", "function", "function", "function"]);
    expect(
      projectMenuItems(project(1, true) as never, asleep, true, act).every(
        (i) => i.href !== undefined || i.disabled === true,
      ),
    ).toBe(true);
  });
});
