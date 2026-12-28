import type { Session, SessionState } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { desktopRoute } from "../desktop-route.ts";
import { t } from "../i18n/uk.ts";
import { effectiveProviders } from "../providers/capabilities.ts";
import { Menu } from "./Menu.tsx";
import { type MenuActions, type MenuRoster, meadowMenuItems } from "./menu-items.ts";
import { isMenuPress, opensMenu, placeAt } from "./menu-press.ts";

const T = "2026-12-01T10:00:00.000Z";
const actions: MenuActions = {
  add: vi.fn(),
  ask: vi.fn(),
  interrupt: vi.fn(),
  stop: vi.fn(),
  continueIn: vi.fn(),
  remove: vi.fn(),
};

function one(state: SessionState, steer: Partial<Session["steer"]> = {}, extra = {}): Session {
  return {
    sessionId: "ses_1",
    projectId: "prj_1",
    title: "Demo",
    origin: "hub",
    holder: "none",
    state,
    steer: {
      message: false,
      interrupt: false,
      continue: false,
      stop: false,
      reason: null,
      ...steer,
    },
    ...extra,
  } as Session;
}

function items(session: Session, agentId: string | null = null, sub?: object) {
  const roster: MenuRoster = {
    sessions: [session],
    projects: [],
    attention: [],
    subagents: sub
      ? [{ sessionId: "ses_1", agentId: "a1", state: "running", ...sub } as never]
      : [],
  };
  return meadowMenuItems({
    target: { sessionId: session.sessionId, agentId },
    roster,
    providers: effectiveProviders(null),
    now: Date.parse(T),
    actions,
  });
}
const labels = (list: ReturnType<typeof items>) => list.map((item) => item.label);

describe("meadow menu items (FB-121)", () => {
  const ask = t("meadow.menu.ask");
  const interrupt = t("composer.interrupt");
  const stop = t("composer.stop");
  const go = t("composer.continue");
  const remove = t("session.remove");

  it("offers on a slime only what its state has", () => {
    const held = { message: true, stop: true };
    expect(labels(items(one("working", { ...held, interrupt: true })))).toEqual([interrupt, stop]);
    expect(labels(items(one("waiting", held)))).toEqual([stop]);
    expect(labels(items(one("idle", held)))).toEqual([ask, stop, remove]);
    expect(labels(items(one("asleep", { continue: true })))).toEqual([ask, go, remove]);
    expect(labels(items(one("ended", { continue: true })))).toEqual([ask, go, remove]);
  });

  it("gives a PhpStorm session only what its chat offers", () => {
    const plugin = { origin: "plugin" };
    expect(labels(items(one("working", {}, plugin)))).toEqual([]);
    expect(labels(items(one("asleep", {}, plugin)))).toEqual([remove]);
  });

  it("gives a subagent the status ask alone, greyed with the reason when it cannot be asked", () => {
    const quiet = { state: "silent", ask: { possible: true, reason: null } };
    expect(items(one("working", { interrupt: true }), "a1", quiet)).toMatchObject([{ label: ask }]);
    const busy = { state: "running", ask: { possible: false, reason: "not_silent" } };
    expect(items(one("working"), "a1", busy)).toMatchObject([
      { label: ask, disabled: true, title: t("subagents.askReason.not_silent") },
    ]);
    expect(items(one("working"), "a1")).toEqual([]);
  });

  it("offers Add alone on empty ground, and nothing for a slime that is gone", () => {
    const base = { projects: [], attention: [], subagents: [], sessions: [] };
    const at = { providers: effectiveProviders(null), now: 0, actions, roster: base };
    expect(labels(meadowMenuItems({ ...at, target: null }))).toEqual([t("meadow.menu.add")]);
    expect(meadowMenuItems({ ...at, target: { sessionId: "x", agentId: null } })).toEqual([]);
    expect(desktopRoute("/launch", "")).toEqual({ layout: "hub", sidebar: "launch" });
  });
});

describe("meadow menu (FB-121)", () => {
  it("is a menu of menu items", () => {
    const html = renderToStaticMarkup(
      <Menu
        at={{ x: 1, y: 2 }}
        items={[{ label: "one" }, { label: "two", disabled: true, separatorBefore: true }]}
        label="menu"
        onClose={() => {}}
      />,
    );
    expect(html).toContain('role="menu"');
    expect(html.match(/role="menuitem"/g)).toHaveLength(2);
    expect(html).toContain("dropbutton-separator");
  });

  it("keeps a right button and a Mac's Ctrl+click out of the gestures", () => {
    expect(isMenuPress({ button: 2, ctrlKey: false }, false)).toBe(true);
    expect(isMenuPress({ button: 0, ctrlKey: true }, true)).toBe(true);
    expect(isMenuPress({ button: 0, ctrlKey: true }, false)).toBe(false);
    expect(isMenuPress({ button: 0, ctrlKey: false }, true)).toBe(false);
  });

  it("does not open on a touch or pen long press", () => {
    expect([opensMenu("mouse"), opensMenu("touch"), opensMenu("pen")]).toEqual([
      true,
      false,
      false,
    ]);
  });

  it("stays inside the window", () => {
    const window = { width: 800, height: 600 };
    const size = { width: 200, height: 100 };
    expect(placeAt({ x: 10, y: 20 }, size, window)).toEqual({ left: 10, top: 20 });
    expect(placeAt({ x: 790, y: 590 }, size, window)).toEqual({ left: 590, top: 490 });
  });
});
