/** FB-50: the collapsed "Сплячі (N)" group in the desktop sidebar and the phone list. */
import { DEFAULT_HEALTH, type Device, type Project, type Session } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { t } from "../i18n/uk.ts";
import { PhoneSessionList } from "../phone/PhoneSessions.tsx";
import { HomePage } from "./HomePage.tsx";

const T = "2026-12-10T10:00:00.000Z";
const NOW = Date.parse(T);
const rosterState = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("../app-state.ts", () => ({ useRoster: () => rosterState.current }));

const project = (extra: Partial<Project> = {}): Project => ({
  projectId: "prj_1",
  name: "Shop",
  rootPath: "/x/shop",
  color: "#3E63DD",
  active: true,
  shape: "dome",
  ignoredFolders: [],
  sleepSweepMs: 86_400_000,
  groupAsleep: true,
  createdAt: T,
  updatedAt: T,
  ...extra,
});

function session(id: string, extra: Partial<Session> = {}): Session {
  return {
    sessionId: id,
    projectId: "prj_1",
    title: `title ${id}`,
    cwd: "/x/shop",
    relativeCwd: "",
    origin: "cli",
    holder: "none",
    state: "asleep",
    stateSince: T,
    waitingFor: null,
    activity: { kind: "sleeping", since: T, tool: null },
    live: false,
    steer: { message: false, interrupt: false, continue: false, stop: false, reason: null },
    attentionCount: 0,
    artifactCount: 0,
    subagentCounts: { running: 0, silent: 0, flagged: 0 },
    lastActivityAt: T,
    unseenTurnEndAt: null,
    ...extra,
  } as unknown as Session;
}

const SESSIONS = [
  session("work", { state: "idle", live: true }),
  session("sleep1"),
  session("sleep2"),
  session("seen-not", { unseenTurnEndAt: T as Session["stateSince"] }),
];

function sidebar(p: Project): string {
  rosterState.current = {
    projects: [p],
    sessions: SESSIONS,
    health: DEFAULT_HEALTH,
    coreStartedAt: null,
    phase: "live",
    attention: [],
    subagents: [],
  };
  return renderToStaticMarkup(<HomePage device={{ name: "Mac" } as Device} />);
}

describe("sidebar asleep group", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("folds the asleep sessions into one collapsed row at the bottom of the project's list", () => {
    const html = sidebar(project());
    expect(html).toContain(t("asleep.group", { n: 2 }));
    expect(html).toMatch(/class="asleep-toggle" aria-expanded="false"/);
    expect(html).toContain("title work");
    // An asleep session with an unseen update stays in the main list.
    expect(html).toContain("title seen-not");
    expect(html).not.toContain("title sleep1");
    expect(html.indexOf("title work")).toBeLessThan(html.indexOf(t("asleep.group", { n: 2 })));
    expect(html.indexOf("title seen-not")).toBeLessThan(html.indexOf(t("asleep.group", { n: 2 })));
  });

  it("expands in place when this device left it open", () => {
    vi.stubGlobal("localStorage", { getItem: () => "1", setItem() {}, removeItem() {} });
    const html = sidebar(project());
    expect(html).toMatch(/class="asleep-toggle" aria-expanded="true"/);
    expect(html).toContain("title sleep1");
    expect(html).toContain("title sleep2");
    expect(html.indexOf(t("asleep.group", { n: 2 }))).toBeLessThan(html.indexOf("title sleep1"));
  });

  it("shows every session in the list when the project turned grouping off", () => {
    const html = sidebar(project({ groupAsleep: false }));
    expect(html).not.toContain("asleep-toggle");
    expect(html).toContain("title sleep1");
    expect(html).toContain("title sleep2");
  });
});

describe("phone list asleep group", () => {
  it("folds a project's asleep sessions into one row named with the project", () => {
    const html = renderToStaticMarkup(
      <PhoneSessionList sessions={SESSIONS} projects={[project()]} now={NOW} />,
    );
    expect(html).toContain(t("asleep.groupOf", { project: "Shop", n: 2 }));
    expect(html).toContain("title work");
    expect(html).not.toContain("title sleep1");
  });

  it("lists them plainly when grouping is off", () => {
    const html = renderToStaticMarkup(
      <PhoneSessionList
        sessions={SESSIONS}
        projects={[project({ groupAsleep: false })]}
        now={NOW}
      />,
    );
    expect(html).not.toContain("asleep-toggle");
    expect(html).toContain("title sleep1");
  });
});
