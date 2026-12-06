/** FB-13: "Remove all asleep" in the sidebar groups. */
import { DEFAULT_HEALTH, type Device, type Session } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { t } from "../i18n/uk.ts";
import { HomePage, hasAsleep, removeAllAsleep } from "./HomePage.tsx";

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

  it("offers Set inactive on active projects and Set active on inactive ones", () => {
    const [before, section] = render().split('<details class="inactive-projects">');
    expect(before).toContain(t("home.setInactive"));
    expect(before).not.toContain(t("home.setActive"));
    expect(section).toContain(t("home.setActive"));
    expect(section).not.toContain(t("home.setInactive"));
  });
});
