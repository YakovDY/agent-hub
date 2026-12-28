/**
 * The phone views (story 6.2): Attention and Sessions render from a snapshot, no desktop layout
 * classes, the same API functions as desktop, the pairing call, and the phone CSS rules.
 */
import { readFileSync } from "node:fs";
import type { AttentionSummary, Project, Session } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { answerAttention } from "../api/attention.ts";
import { AttentionCard } from "../components/AttentionCard.tsx";
import { rowMenuItems } from "../components/SessionRow.tsx";
import { t } from "../i18n/uk.ts";
import { HistoryList } from "../pages/HistoryPage.tsx";
import { desktopDeviceName, PairPage, submitPairing } from "../pages/PairPage.tsx";
import { sessionPath } from "../router.ts";
import { linkToast, PhoneTabs, phoneTab } from "./PhoneApp.tsx";
import { LiveRequest, newestFirst, PhoneAttentionList } from "./PhoneAttention.tsx";
import { DesktopLink, InterruptButton } from "./PhoneConversation.tsx";
import { PhoneSessionList } from "./PhoneSessions.tsx";
import { DesktopLinks } from "./PhoneSettings.tsx";
import { phoneHistoryPath, phoneLaunchPath, phoneSessionPath } from "./routes.ts";

const T = "2026-12-01T10:00:00.000Z";
const NOW = Date.parse(T) + 5 * 60_000;

function project(n: number, color: string): Project {
  return {
    projectId: `prj_${n}`,
    name: `Project ${n}`,
    rootPath: `/x/p${n}`,
    color,
    active: true,
    shape: "dome",
    ignoredFolders: [],
    sleepSweepMs: 86_400_000,
    groupAsleep: true,
    createdAt: T,
    updatedAt: T,
  };
}

function session(id: string, projectId: string, extra: Partial<Session> = {}): Session {
  return {
    sessionId: id,
    projectId,
    title: `Session ${id}`,
    cwd: "/x",
    relativeCwd: "",
    origin: "hub",
    holder: "host",
    state: "waiting",
    stateSince: T,
    waitingFor: "permission_prompt",
    activity: { kind: "calling_user", since: T, tool: null },
    live: true,
    pid: 1,
    backgroundId: null,
    backgroundState: null,
    startedAt: T,
    lastActivityAt: T,
    endReason: null,
    steer: { message: true, interrupt: true, continue: false, stop: true, reason: null },
    warning: null,
    attentionCount: 1,
    artifactCount: 0,
    subagentCounts: { running: 0, silent: 0, flagged: 0 },
    alert: null,
    alertAt: null,
    ...extra,
  };
}

function request(
  id: string,
  sessionId: string,
  projectId: string,
  extra: Partial<AttentionSummary>,
) {
  return {
    id,
    sessionId,
    projectId,
    agentId: null,
    kind: "permission",
    toolName: "Bash",
    toolUseId: `toolu_${id}`,
    state: "open",
    channel: "host",
    answerable: true,
    answerAt: null,
    openedAt: T,
    resolvedAt: null,
    resolvedBy: null,
    decision: null,
    deviceName: null,
    ...extra,
  } as AttentionSummary;
}

const PROJECTS = [project(1, "#E5484D"), project(2, "#3E63DD")];
const SESSIONS = [
  session("s1", "prj_1"),
  session("s2", "prj_2", {
    waitingFor: "question",
    activity: { kind: "calling_user", since: T, tool: null },
  }),
  session("s3", "prj_2", { state: "working", waitingFor: null, attentionCount: 0 }),
];
const ATTENTION = [
  request("att_old", "s1", "prj_1", { openedAt: "2026-12-01T10:00:00.000Z" }),
  request("att_new", "s2", "prj_2", { kind: "question", openedAt: "2026-12-01T10:03:00.000Z" }),
];

/** The session rows of a rendered list, without the FB-81 projects section under them. */
function sessionRows(html: string): string {
  const at = html.indexOf('class="phone-projects"');
  return at < 0 ? html : html.slice(0, at);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("phone Attention and Sessions tabs", () => {
  it("lists both requests newest first with project colour and kind", () => {
    expect(newestFirst(ATTENTION).map((a) => a.id)).toEqual(["att_new", "att_old"]);
    const html = renderToStaticMarkup(
      <PhoneAttentionList
        attention={ATTENTION}
        projects={PROJECTS}
        sessions={SESSIONS}
        renderCard={(id) => <div data-card={id} />}
      />,
    );
    expect(html.indexOf("att_new")).toBeLessThan(html.indexOf("att_old"));
    expect(html).toContain("#3E63DD");
    expect(html).toContain("#E5484D");
    expect(html).toContain(t("attention.kind.question"));
    expect(html).toContain(t("attention.kind.permission"));
    expect(html).toContain('href="/m/s/s1"');
    expect(html).not.toMatch(/split|shell-wide/);
  });

  it("lists every session with status, colour bar and waiting badge", () => {
    const html = renderToStaticMarkup(
      <PhoneSessionList sessions={SESSIONS} projects={PROJECTS} now={NOW} />,
    );
    for (const id of ["s1", "s2", "s3"]) expect(html).toContain(`data-session-id="${id}"`);
    expect(html).toContain("state-waiting");
    expect(html).toContain("state-working");
    expect(html).toContain(t("waitingFor.question"));
    expect(html).toContain(t("session.waitingForAnswer", { n: 1 }));
    expect(html).toContain("--project-color:#E5484D");
    expect(html).toContain('href="/m/s/s3"');
    expect(html).not.toMatch(/split|shell-wide/);
    expect(
      renderToStaticMarkup(<PhoneSessionList sessions={[]} projects={[]} now={NOW} />),
    ).toContain(t("phone.noSessions"));
  });

  it("FB-26: lists the unseen-update dot before the status of a session with an unseen update", () => {
    const html = renderToStaticMarkup(
      <PhoneSessionList
        sessions={[session("s1", "prj_1", { unseenTurnEndAt: T }), session("s2", "prj_2")]}
        projects={PROJECTS}
        now={NOW}
      />,
    );
    expect(html.match(/class="unseen-dot"/g)).toHaveLength(1);
    expect(html).toContain(`aria-label="${t("session.unseenUpdate")}"`);
    expect(html.indexOf("unseen-dot")).toBeLessThan(html.indexOf("state-chip"));
  });

  it("FB-70 S6: a row has the crumb line, a clamped title link with the full name, the chip line and a menu", () => {
    const long = "П".repeat(110);
    const html = renderToStaticMarkup(
      <PhoneSessionList
        sessions={[session("s1", "prj_1", { title: long, state: "idle", attentionCount: 0 })]}
        projects={PROJECTS}
        now={NOW}
      />,
    );
    expect(html).toContain(`title="${long}"`);
    expect(html).toContain(`>${long}</a>`);
    expect(html).toContain('class="phone-crumb"');
    expect(html.indexOf("phone-crumb")).toBeLessThan(html.indexOf("phone-row-link"));
    // The project name is in the crumb only, never in the meta line.
    // FB-81: the projects section below the rows names it again; the rows name it once.
    expect(sessionRows(html).match(/Project 1/g)).toHaveLength(1);
    expect(html).toContain(t("session.moreActions", { name: long }));
    expect(html).not.toContain(`>${t("takeOver.action")}</a>`);
    const css = readFileSync(new URL("./phone.css", import.meta.url), "utf8");
    expect(css).toContain("-webkit-line-clamp: 3");
    expect(css).toContain("font-size: var(--text-lg)");
    expect(css).toMatch(
      /\.phone \.phone-session \.row-menu \.dropbutton-caret \{\s*width: 44px;\s*min-height: 44px;/,
    );
  });

  it("FB-70 S6: a waiting row shows one merged chip link to the attention tab, no separate mark", () => {
    const html = renderToStaticMarkup(
      <PhoneSessionList
        sessions={[session("s1", "prj_1", { state: "waiting", attentionCount: 2 })]}
        projects={PROJECTS}
        now={NOW}
      />,
    );
    expect(html).toContain("has-attention");
    expect(html).toContain('href="/m/"');
    expect(html).not.toContain("attention-mark");
  });

  it("FB-70 S6: the menu offers 'Продовжити в хабі' with the phone confirm link only when steer.takeOver is true (FB-7)", () => {
    const steer = (takeOver: boolean) => ({
      message: true,
      interrupt: false,
      continue: false,
      stop: false,
      takeOver,
      reason: null,
    });
    const items = (takeOver: boolean) =>
      rowMenuItems({
        session: session("p1", "prj_1", {
          holder: "plugin",
          state: "idle",
          steer: steer(takeOver),
        }),
        name: "n",
        renameable: true,
        removable: true,
        busy: false,
        path: phoneSessionPath,
        onRename: () => {},
        onRemove: () => {},
      });
    expect(items(true).map((i) => i.label)).toEqual([
      t("takeOver.action"),
      t("rename.action"),
      t("session.remove"),
    ]);
    expect(items(true)[0]?.href).toBe("/m/s/p1?takeover=1");
    expect(items(false).map((i) => i.label)).toEqual([t("rename.action"), t("session.remove")]);
  });

  it("an untitled session shows the project name once, in the crumb (FB-5, FB-70)", () => {
    const html = renderToStaticMarkup(
      <PhoneSessionList
        sessions={[session("abcdef0123", "prj_1", { title: null })]}
        projects={PROJECTS}
        now={NOW}
      />,
    );
    expect(html).toContain(">abcdef01</a>");
    // FB-81: the projects section below the rows names it again; the rows name it once.
    expect(sessionRows(html).match(/Project 1/g)).toHaveLength(1);
  });

  it("moves inactive projects' requests and sessions into a closed section (FB-18)", () => {
    const projects = PROJECTS.map((p, i) => (i === 0 ? { ...p, active: false } : p));
    const list = renderToStaticMarkup(
      <PhoneAttentionList
        attention={ATTENTION}
        projects={projects}
        sessions={SESSIONS}
        renderCard={(id) => <div data-card={id} />}
      />,
    );
    expect(list).toContain("inactive-projects");
    expect(list).toContain(t("phone.inactiveWaiting", { n: 1 }));
    expect(list).toContain("data-card");
    const sessions = renderToStaticMarkup(
      <PhoneSessionList sessions={SESSIONS} projects={projects} now={NOW} />,
    );
    expect(sessions).toContain("inactive-projects");
    const none = renderToStaticMarkup(
      <PhoneSessionList sessions={SESSIONS} projects={PROJECTS} now={NOW} />,
    );
    expect(none).not.toContain("inactive-projects");
  });

  it("FB-81: lists each project with a '＋' launch link and History in its menu", () => {
    const html = renderToStaticMarkup(
      <PhoneSessionList sessions={SESSIONS} projects={PROJECTS} now={NOW} />,
    );
    expect(html).toContain("phone-projects");
    for (const p of PROJECTS) {
      expect(html).toContain(`href="${phoneLaunchPath(p.projectId)}"`);
      expect(html).toContain(`aria-label="${t("launch.formLabel", { project: p.name })}"`);
      expect(html).toContain(`aria-label="${t("home.moreActions", { project: p.name })}"`);
    }
    expect(html).toContain(`title="${t("home.launch")}"`);
    // History is in the closed menu, built from the same items.
    expect(phoneHistoryPath("prj_1")).toBe("/m/history/prj_1");
  });

  it("FB-81: with no sessions the projects stay launchable; inactive ones sit in the closed section", () => {
    const projects = PROJECTS.map((p, i) => (i === 1 ? { ...p, active: false } : p));
    const html = renderToStaticMarkup(
      <PhoneSessionList sessions={[]} projects={projects} now={NOW} />,
    );
    expect(html).toContain(t("phone.noSessions"));
    expect(html).toContain(`href="${phoneLaunchPath("prj_1")}"`);
    const inactive = html.slice(html.indexOf("inactive-projects"));
    expect(inactive).toContain(`href="${phoneLaunchPath("prj_2")}"`);
  });

  it("FB-81: launch, History and metrics belong to the Сесії tab", () => {
    expect(phoneTab("launch")).toBe("sessions");
    expect(phoneTab("history")).toBe("sessions");
    expect(phoneTab("metrics")).toBe("sessions");
    expect(phoneTab("session")).toBe("sessions");
    expect(phoneTab("request")).toBe("attention");
    expect(phoneTab("settings")).toBe("settings");
  });

  it("FB-81: History rows link to the phone conversation", () => {
    const history = renderToStaticMarkup(
      <HistoryList
        items={[
          {
            sessionId: "h1",
            projectId: "prj_1",
            title: "Old",
            relativeCwd: "",
            state: "ended",
            removed: false,
            lastActivityAt: T,
            createdAt: null,
            origin: "hub",
            gitBranch: null,
          } as never,
        ]}
        now={NOW}
        hasMore={false}
        loading={false}
        onLoadMore={() => {}}
        sessionHref={phoneSessionPath}
      />,
    );
    expect(history).toContain(`href="${phoneSessionPath("h1")}"`);
    expect(history).not.toContain(`href="${sessionPath("h1")}"`);
  });

  it("marks the current tab and counts the open requests", () => {
    const html = renderToStaticMarkup(<PhoneTabs current="sessions" attentionCount={2} />);
    expect(html).toContain(`${t("phone.tab.attention")} (2)`);
    expect(html).toMatch(new RegExp(`aria-current="page"[^>]*>${t("phone.tab.sessions")}`));
  });
});

describe("the live request on the phone", () => {
  it("is disabled while the link is down and enabled while live", () => {
    expect(
      (LiveRequest({ attentionId: "a", live: false }) as { props: { linkDown: boolean } }).props
        .linkDown,
    ).toBe(true);
    expect(
      (LiveRequest({ attentionId: "a", live: true }) as { props: { linkDown: boolean } }).props
        .linkDown,
    ).toBe(false);
  });

  it("renders the card with disabled answer buttons when busy (link down)", () => {
    const html = renderToStaticMarkup(
      <AttentionCard
        summary={ATTENTION[0] as AttentionSummary}
        detail={{
          title: null,
          description: "run",
          inputText: "ls",
          cut: false,
          questions: [],
          suggestions: [],
        }}
        project={PROJECTS[0]}
        session={SESSIONS[0]}
        resolved={null}
        now={NOW}
        busy={true}
        error={null}
        onAllow={() => {}}
        onDeny={() => {}}
        onAnswer={() => {}}
      />,
    );
    expect(html).toMatch(new RegExp(`<button[^>]*disabled[^>]*>\\s*${t("attention.allow")}`));
  });
});

describe("phone actions go through the desktop API functions", () => {
  it("approve posts attention.answer with the given commandId", async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, body: JSON.parse(String(init.body)) });
        throw new TypeError("down");
      }),
    );
    await expect(
      answerAttention("t", { attentionId: "att_1", behavior: "allow", commandId: "cmd_X" }),
    ).rejects.toThrow();
    expect(calls[0]?.url).toBe("/api/v1/commands/attention.answer");
    expect(calls[0]?.body).toMatchObject({
      attentionId: "att_1",
      behavior: "allow",
      commandId: "cmd_X",
    });
  });

  it("the toolbar interrupt shows only while the session's steer allows it", () => {
    const on = renderToStaticMarkup(
      <InterruptButton
        steer={SESSIONS[0]?.steer as Session["steer"]}
        onInterrupt={async () => {}}
      />,
    );
    expect(on).not.toContain("disabled");
    // FB-78: an icon button (FB-75) named Перервати, no visible text to break at 320 px.
    expect(on).toContain(`aria-label="${t("composer.interrupt")}"`);
    expect(on).toContain("icon-btn");
    expect(on).not.toContain(`>${t("composer.interrupt")}<`);
    const off = renderToStaticMarkup(
      <InterruptButton
        steer={{
          message: false,
          interrupt: false,
          continue: false,
          stop: false,
          reason: "not_live",
        }}
        onInterrupt={async () => {}}
      />,
    );
    // FB-70 D7: absent while the session cannot be interrupted.
    expect(off).toBe("");
  });
});

describe("links to the desktop layout", () => {
  it("settings link to / and /settings, the conversation to its desktop session path", () => {
    const settings = renderToStaticMarkup(<DesktopLinks />);
    expect(settings).toContain('href="/"');
    expect(settings).toContain('href="/settings"');
    const conversation = renderToStaticMarkup(<DesktopLink sessionId="s1" />);
    expect(conversation).toContain(`href="${sessionPath("s1")}"`);
  });
});

describe("phone pairing", () => {
  it("sends formFactor phone", async () => {
    const pair = vi.fn(async () => {});
    await submitPairing({ code: " K7QM-2XRT ", name: " Phone ", formFactor: "phone" }, pair);
    expect(pair).toHaveBeenCalledWith("K7QM-2XRT", "Phone", "phone");
  });

  it("leaves formFactor out on the desktop page", async () => {
    const pair = vi.fn(async () => {});
    await submitPairing({ code: "A", name: "Mac sidebar" }, pair);
    expect(pair.mock.calls[0]).toEqual(["A", "Mac sidebar"]);
  });

  it("defaults the device name to the page's own", () => {
    vi.stubGlobal("window", { location: { hash: "#code=K7QM-2XRT" } });
    expect(
      renderToStaticMarkup(<PairPage formFactor="phone" defaultName="Phone" home="/m/" />),
    ).toContain('value="Phone"');
    expect(renderToStaticMarkup(<PairPage defaultName="Office PC" />)).toContain(
      'value="Office PC"',
    );
  });

  it("names a desktop browser after its platform", () => {
    expect(desktopDeviceName({ userAgentData: { platform: "Windows" } })).toBe(
      t("pair.device.windows"),
    );
    expect(desktopDeviceName({ platform: "Win32" })).toBe(t("pair.device.windows"));
    expect(desktopDeviceName({ userAgentData: { platform: "macOS" } })).toBe(t("pair.device.mac"));
    expect(desktopDeviceName({ platform: "MacIntel" })).toBe(t("pair.device.mac"));
    expect(desktopDeviceName({ platform: "Linux x86_64" })).toBe(t("pair.device.linux"));
    expect(desktopDeviceName({})).toBe(t("pair.device.other"));
  });
});

describe("phone.css", () => {
  const css = readFileSync(new URL("./phone.css", import.meta.url), "utf8");

  it("FB-60: the header keeps the layout switch at the end and no visible app name", () => {
    expect(css).toMatch(/\.phone-head \{[^}]*justify-content: flex-end/);
    expect(css).not.toContain(".phone-title");
    const app = readFileSync(new URL("./PhoneApp.tsx", import.meta.url), "utf8");
    expect(app).toContain('<h1 className="visually-hidden">{t("app.name")}</h1>');
  });

  it("keeps touch targets at 44 px and a one-column, wrapping layout", () => {
    expect(css).toMatch(/\.phone button[\s\S]*?min-height: 44px;[\s\S]*?min-width: 44px;/);
    expect(css).toContain(".phone .phone-tabs a");
    expect(css).toContain(".phone .phone-row-link");
    expect(css).toMatch(/\.phone \.phone-link \{[^}]*min-height: 44px/);
    expect(css).toMatch(/\.phone \.phone-link \{[^}]*display: inline-flex/);
    expect(css).toMatch(/\.phone-tabs \{[^}]*height: 56px/);
    expect(css).toMatch(/\.phone \.composer \{[^}]*bottom: calc\(56px/);
    expect(css).not.toContain("a.attention-mark");
    expect(css).toContain("overflow-wrap: anywhere");
    expect(css).toContain("env(safe-area-inset-bottom)");
    expect(css).toMatch(/\.phone pre,\s*\.phone code \{[^}]*overflow-x: auto/);
  });

  it("FB-81: the tab bar keeps an even side margin at 320 px and 44 px targets", () => {
    expect(css).toMatch(
      /\.phone-tabs \{[^}]*padding: 0 var\(--space-2\) env\(safe-area-inset-bottom\)/,
    );
    expect(css).toMatch(/\.phone \.phone-tabs a \{[^}]*min-height: 44px/);
    expect(css).toMatch(/\.phone \.phone-tabs a \{[^}]*min-width: 0/);
    // FB-107: a tab is as wide as its word needs, and the word stays on one line.
    expect(css).toMatch(/\.phone \.phone-tabs a \{[^}]*flex: 1 1 auto;[^}]*white-space: nowrap/);
    expect(css).not.toMatch(/\.phone \.phone-tabs a \{[^}]*text-overflow: ellipsis/);
  });

  it("keeps Interrupt reachable: sticky head at the top, notices float over it (FB-25)", () => {
    expect(css).toMatch(
      /\.phone-conversation-head \{[^}]*position: sticky;[^}]*top: 0;[^}]*z-index: 1;[^}]*background: var\(--surface-1\)/,
    );
    // Nothing reserves space for a banner any more.
    expect(css).not.toContain(".phone-banner");
    expect(css).toMatch(
      /\.phone \.toast-stack \{[^}]*top: calc\(env\(safe-area-inset-top\) \+ 8px\);[^}]*right: 16px;[^}]*left: 16px/,
    );
    expect(css).toMatch(/\.phone \.toast-close \{[^}]*min-height: 44px/);
  });

  it("FB-81: card heads keep their labels whole and bar rows put the label on its own line", () => {
    expect(css).toMatch(
      /\.phone \.card-head \.card-note,\s*\.phone \.card-head \.card-actions \{[^}]*white-space: nowrap/,
    );
    expect(css).toMatch(/\.phone \.chart-row-label \{[^}]*grid-column: 1 \/ -1/);
    expect(css).toMatch(/\.phone \.phone-project \{[^}]*min-height: 44px/);
  });

  it("has no fixed width above 358 px (390 px minus gutters)", () => {
    const widths = [...css.matchAll(/(?<![-\w])(?:width|min-width)\s*:\s*(\d+)px/g)].map((m) =>
      Number(m[1]),
    );
    for (const width of widths) expect(width).toBeLessThanOrEqual(358);
  });
});

describe("suggested next message (FB-115)", () => {
  it("reaches the composer on the phone and on the desktop", () => {
    for (const file of ["./PhoneConversation.tsx", "../pages/ConversationPage.tsx"]) {
      const source = readFileSync(new URL(file, import.meta.url), "utf8");
      expect(source).toContain("suggestion={rosterSession?.suggestion}");
    }
  });
});

describe("phone link notice (FB-25)", () => {
  it("is a sticky toast: an unreachable hub is an error, connecting is info", () => {
    expect(linkToast("Хаб недоступний", true)).toMatchObject({
      key: "link",
      tone: "error",
      sticky: true,
      attrs: { "data-link": "down" },
    });
    expect(linkToast("Підключення до хаба…", false).tone).toBe("info");
  });

  it("passes the pinned variant to the live card", () => {
    expect(
      (
        LiveRequest({ attentionId: "a", live: true, variant: "pinned" }) as {
          props: { variant: string };
        }
      ).props.variant,
    ).toBe("pinned");
    expect(
      (LiveRequest({ attentionId: "a", live: true }) as { props: { variant: string } }).props
        .variant,
    ).toBe("full");
  });
});
