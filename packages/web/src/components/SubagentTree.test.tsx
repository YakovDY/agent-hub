import { readFileSync } from "node:fs";
import type { Session, SubagentSummary } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ApiError, NetworkError } from "../api/client.ts";
import { formatTime } from "../i18n/format.ts";
import { t } from "../i18n/uk.ts";
import { subagentPath } from "../router.ts";
import { SessionRow } from "./SessionRow.tsx";
import {
  askFailureText,
  askReasonText,
  markFailureText,
  SubagentTree,
  subagentActivityText,
  subagentCountText,
  subagentMark,
} from "./SubagentTree.tsx";

const T = "2026-12-02T10:00:00.000Z";
const NOW = Date.parse(T) + 125_000;

function sub(agentId: string, extra: Partial<SubagentSummary> = {}): SubagentSummary {
  return {
    sessionId: "s1",
    agentId,
    projectId: "prj_1",
    agentType: "general-purpose",
    shape: "foreground",
    parentToolUseId: "toolu_1",
    state: "running",
    activity: { kind: "running", since: T, tool: "Bash" },
    inTool: { name: "Bash", since: T, cpuActive: false },
    longRunning: false,
    startedAt: T,
    endedAt: null,
    endReason: null,
    lastSignAt: T,
    silentSince: null,
    episode: null,
    ask: { possible: false, reason: "not_silent" },
    ...extra,
  };
}

describe("SubagentTree", () => {
  it("shows nothing for a session without subagents", () => {
    expect(renderToStaticMarkup(<SubagentTree sessionId="s1" subagents={[]} now={NOW} />)).toBe("");
  });

  it("shows a chevron with the count and one row per subagent: type, fg/bg/?, activity, link", () => {
    const html = renderToStaticMarkup(
      <SubagentTree
        sessionId="s1"
        now={NOW}
        subagents={[
          sub("a1"),
          sub("a2", { shape: "background", agentType: "Explore" }),
          sub("a3", { shape: "unknown" }),
        ]}
      />,
    );
    expect(html).toContain("<details");
    expect(html).toContain(`<summary>${t("subagents.count", { n: 3 })}</summary>`);
    expect(html).toContain(`>${t("subagents.shape.foreground.mark")}<`);
    expect(html).toContain(`>${t("subagents.shape.background.mark")}<`);
    expect(html).toContain(">?<");
    expect(html).toContain(`${t("activity.running")} Bash 2 хв`);
    expect(html).toContain(`href="${subagentPath("s1", "a2")}"`);
    expect(html).toContain(">Explore</a>");
  });

  it("greys a finished subagent and shows when it ended", () => {
    const html = renderToStaticMarkup(
      <SubagentTree
        sessionId="s1"
        now={NOW}
        subagents={[
          sub("a1", {
            state: "finished",
            endedAt: "2026-12-02T10:01:00.000Z",
            endReason: "stopped",
            inTool: null,
          }),
        ]}
      />,
    );
    expect(html).toContain('class="subagent finished"');
    expect(html).toContain(t("subagents.finished"));
    expect(html).toContain('<time dateTime="2026-12-02T10:01:00.000Z">1 хв тому</time>');
    expect(html).not.toContain(`${t("activity.running")} Bash`);
  });

  it("renders the agent type as text, never as markup", () => {
    const html = renderToStaticMarkup(
      <SubagentTree
        sessionId="s1"
        now={NOW}
        subagents={[sub("a1", { agentType: "<img src=x onerror=alert(1)>" })]}
      />,
    );
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });

  it("counts and activity text", () => {
    expect(subagentCountText(1)).toBe("1 субагент");
    expect(subagentCountText(2)).toBe("2 субагенти");
    expect(
      subagentActivityText(
        sub("a1", { activity: { kind: "calling_user", since: T, tool: null } }),
        NOW,
      ),
    ).toBe(`${t("activity.calling_user")} 2 хв`);
  });

  it("marks silent, flagged (both reasons) and long-running subagents (E04 story 2)", () => {
    const silentSince = "2026-12-02T09:55:00.000Z"; // 7m before NOW
    const quiet = sub("a1", { state: "silent", silentSince });
    expect(subagentMark(quiet, NOW)).toEqual({ kind: "silent", text: "мовчить 7 хв" });
    const noOutput = sub("a2", {
      state: "flagged_stuck",
      silentSince: "2026-12-02T09:53:00.000Z",
      inTool: null,
      episode: {
        episodeId: "epi_01J9Z3K5V7X8Y9Z0A1B2C3D4E1",
        silentSince: "2026-12-02T09:53:00.000Z",
        askedAt: null,
        askSkipped: null,
        flaggedAt: T,
        flagReason: "no_output",
        falseAlarm: false,
        endedAt: null,
        outcome: null,
      },
    });
    expect(subagentMark(noOutput, NOW)).toEqual({
      kind: "flagged",
      text: "завис? без виводу 9 хв",
    });
    const toolNoCpu = sub("a3", {
      state: "flagged_stuck",
      silentSince,
      inTool: { name: "Bash", since: "2026-12-02T09:17:00.000Z", cpuActive: false },
      episode:
        noOutput.episode === null ? null : { ...noOutput.episode, flagReason: "tool_no_cpu" },
    });
    expect(subagentMark(toolNoCpu, NOW)).toEqual({
      kind: "flagged",
      text: "завис? Bash відкрито 45 хв, без CPU",
    });
    const long = sub("a4", {
      longRunning: true,
      inTool: { name: "Bash", since: "2026-12-02T08:53:00.000Z", cpuActive: true },
    });
    expect(subagentMark(long, NOW)).toEqual({ kind: "long", text: "працює довго 69 хв" });
    expect(subagentMark(sub("a5"), NOW)).toBeNull();
    expect(subagentMark(sub("a6", { state: "finished" }), NOW)).toBeNull();
    const html = renderToStaticMarkup(
      <SubagentTree sessionId="s1" now={NOW} subagents={[quiet, toolNoCpu]} />,
    );
    expect(html).toContain(
      `<summary>${t("subagents.count", { n: 2 })} · позначено завислими: 1 · мовчать: 1</summary>`,
    );
    expect(html).toContain('data-mark="silent"');
    expect(html).toContain("завис? Bash відкрито 45 хв, без CPU");
  });

  it("shows a red flag glyph and an amber dot on the session row (E04 story 2)", () => {
    const base = {
      sessionId: "s1",
      projectId: "prj_1",
      title: "Fix",
      cwd: "/x",
      relativeCwd: "",
      origin: "cli",
      holder: "none",
      state: "working",
      stateSince: T,
      waitingFor: null,
      activity: { kind: "thinking", since: T, tool: null },
      live: true,
      pid: 1,
      backgroundId: null,
      backgroundState: null,
      startedAt: T,
      lastActivityAt: T,
      endReason: null,
      steer: {
        message: false,
        interrupt: false,
        continue: false,
        stop: false,
        reason: "terminal_session",
      },
      warning: null,
      attentionCount: 0,
      artifactCount: 0,
      alert: null,
      alertAt: null,
    } as const;
    const render = (subagentCounts: Session["subagentCounts"]) =>
      renderToStaticMarkup(
        <SessionRow session={{ ...base, subagentCounts }} color="#E5484D" now={NOW} />,
      );
    expect(render({ running: 1, silent: 0, flagged: 0 })).not.toContain("subagent-flag");
    expect(render({ running: 1, silent: 0, flagged: 0 })).not.toContain("subagent-quiet-dot");
    expect(render({ running: 2, silent: 0, flagged: 1 })).toContain('class="subagent-flag"');
    expect(render({ running: 2, silent: 1, flagged: 0 })).toContain('class="subagent-quiet-dot"');
  });

  it("sits under its session row (E04 req 1)", () => {
    const session = {
      sessionId: "s1",
      projectId: "prj_1",
      title: "Fix",
      cwd: "/x",
      relativeCwd: "",
      origin: "cli",
      holder: "none",
      state: "working",
      stateSince: T,
      waitingFor: null,
      activity: { kind: "thinking", since: T, tool: null },
      live: true,
      pid: 1,
      backgroundId: null,
      backgroundState: null,
      startedAt: T,
      lastActivityAt: T,
      endReason: null,
      steer: {
        message: false,
        interrupt: false,
        continue: false,
        stop: false,
        reason: "terminal_session",
      },
      warning: null,
      attentionCount: 0,
      artifactCount: 0,
      subagentCounts: { running: 1, silent: 0, flagged: 0 },
      alert: null,
      alertAt: null,
    } satisfies Session;
    const withTree = renderToStaticMarkup(
      <SessionRow session={session} color="#E5484D" now={NOW} subagents={[sub("a1")]} />,
    );
    expect(withTree).toContain("1 субагент");
    expect(withTree.indexOf("Fix")).toBeLessThan(withTree.indexOf("1 субагент"));
    const without = renderToStaticMarkup(
      <SessionRow session={session} color="#E5484D" now={NOW} />,
    );
    expect(without).not.toContain("subagent");
  });
});

describe("status ask on the subagent row (E04 story 3)", () => {
  const silentSince = "2026-12-02T09:55:00.000Z";
  const quiet = (extra: Partial<SubagentSummary> = {}) =>
    sub("a1", {
      shape: "background",
      state: "silent",
      silentSince,
      ask: { possible: true, reason: null },
      ...extra,
    });
  const html = (subagent: SubagentSummary, onAsk?: () => Promise<void>) =>
    renderToStaticMarkup(
      <SubagentTree
        sessionId="s1"
        now={NOW}
        subagents={[subagent]}
        {...(onAsk ? { onAsk } : {})}
      />,
    );

  it("shows the Ask for status button on a silent or flagged row only while the core says it can go", () => {
    const onAsk = async () => {};
    expect(html(quiet(), onAsk)).toContain(`>${t("subagents.askButton")}</button>`);
    expect(html(quiet({ state: "flagged_stuck" }), onAsk)).toContain(
      `>${t("subagents.askButton")}</button>`,
    );
    expect(html(quiet({ ask: { possible: false, reason: "parent_busy" } }), onAsk)).not.toContain(
      t("subagents.askButton"),
    );
    expect(html(sub("a1"), onAsk)).not.toContain(t("subagents.askButton"));
    // Without a handler (a page with no token) there is no button.
    expect(html(quiet())).not.toContain(t("subagents.askButton"));
  });

  it("says why an ask cannot go on a silent or flagged row", () => {
    const refused = html(
      quiet({ shape: "foreground", ask: { possible: false, reason: "parent_in_subagent_call" } }),
    );
    expect(refused).toContain(
      `не можна запитати: ${t("subagents.askReason.parent_in_subagent_call")}`,
    );
    expect(refused).toContain('data-reason="parent_in_subagent_call"');
    expect(html(quiet({ ask: { possible: false, reason: "no_message_channel" } }))).toContain(
      t("subagents.askReason.no_message_channel"),
    );
    // Not on a running row.
    expect(html(sub("a1", { ask: { possible: false, reason: "not_silent" } }))).not.toContain(
      "не можна запитати",
    );
  });

  it("shows asked HH:MM for the open episode and no reason or button after an ask", () => {
    const askedAt = "2026-12-02T10:01:30.000Z";
    const hhmm = formatTime(askedAt);
    const subagent = quiet({
      state: "status_asked",
      ask: { possible: false, reason: "already_asked" },
      episode: {
        episodeId: "epi_01J9Z3K5V7X8Y9Z0A1B2C3D4E1",
        silentSince,
        askedAt,
        askSkipped: null,
        flaggedAt: null,
        flagReason: null,
        falseAlarm: false,
        endedAt: null,
        outcome: null,
      },
    });
    const out = html(subagent, async () => {});
    expect(out).toContain(`${t("subagents.asked")} <time dateTime="${askedAt}">${hhmm}</time>`);
    expect(out).not.toContain(t("subagents.askButton"));
    expect(out).not.toContain("не можна запитати");
    expect(out).toContain("мовчить 7 хв");
  });

  it("names the reasons and the failure texts with the core's code", () => {
    expect(askReasonText("daily_cap")).toBe("досягнуто денного ліміту");
    expect(askReasonText("future_reason")).toBe("future_reason");
    expect(
      askFailureText(
        new ApiError(422, "ask_not_possible", "no", undefined, { reason: "parent_busy" }),
      ),
    ).toBe("Не надіслано: батьківська сесія чекає на вас або зайнята (parent_busy).");
    expect(askFailureText(new ApiError(409, "channel_busy", "busy"))).toBe(
      "Не надіслано: ядро відхилило запит (channel_busy).",
    );
    expect(askFailureText(new NetworkError("down"))).toBe(t("errors.ask.network"));
  });
});

describe("Not stuck (story 4.4, req 1)", () => {
  const silentSince = "2026-12-02T09:55:00.000Z";
  const episode = (extra: Partial<NonNullable<SubagentSummary["episode"]>> = {}) => ({
    episodeId: "epi_01J9Z3K5V7X8Y9Z0A1B2C3D4E1",
    silentSince,
    askedAt: null,
    askSkipped: null,
    flaggedAt: "2026-12-02T10:00:00.000Z",
    flagReason: "tool_no_cpu" as const,
    falseAlarm: false,
    endedAt: null,
    outcome: "flagged" as const,
    ...extra,
  });
  const flagged = (extra: Partial<SubagentSummary> = {}) =>
    sub("a1", { state: "flagged_stuck", silentSince, episode: episode(), ...extra });
  const html = (subagent: SubagentSummary, withHandler = true) =>
    renderToStaticMarkup(
      <SubagentTree
        sessionId="s1"
        now={NOW}
        subagents={[subagent]}
        {...(withHandler ? { onMarkFalseAlarm: async () => {} } : {})}
      />,
    );

  it("shows a Not stuck button on a flagged episode", () => {
    expect(html(flagged())).toContain(`>${t("subagents.notStuck")}</button>`);
    expect(html(flagged())).not.toContain(t("subagents.markedNotStuck"));
  });

  it("shows Marked not stuck with Undo when the core says it is marked", () => {
    const out = html(flagged({ episode: episode({ falseAlarm: true }) }));
    expect(out).toContain(t("subagents.markedNotStuck"));
    expect(out).toContain(`>${t("subagents.undo")}</button>`);
    expect(out).not.toContain(`>${t("subagents.notStuck")}</button>`);
  });

  it("shows it on a recovered row whose episode was flagged, never on an unflagged one", () => {
    expect(html(sub("a1", { episode: episode({ outcome: "recovered" }) }))).toContain(
      `>${t("subagents.notStuck")}</button>`,
    );
    const quiet = sub("a1", {
      state: "silent",
      silentSince,
      episode: episode({ flaggedAt: null, flagReason: null, outcome: null }),
    });
    expect(html(quiet)).not.toContain(t("subagents.notStuck"));
    expect(html(sub("a1"))).not.toContain(t("subagents.notStuck"));
    // Without a handler (a page with no token) there is no button.
    expect(html(flagged(), false)).not.toContain(t("subagents.notStuck"));
  });

  it("names a refusal with the core's code", () => {
    expect(markFailureText(new ApiError(409, "episode_not_flagged", "no"))).toBe(
      "Не позначено: цей епізод ніколи не позначали (episode_not_flagged).",
    );
    expect(markFailureText(new ApiError(404, "subagent_not_found", "no"))).toBe(
      "Не позначено: ядро відхилило запит (subagent_not_found).",
    );
    expect(markFailureText(new NetworkError("down"))).toBe(t("errors.mark.network"));
  });
});

describe("subagent status on every session row (FB-9)", () => {
  const session = (sessionId: string, counts: Session["subagentCounts"]): Session => ({
    sessionId,
    projectId: "prj_1",
    title: null,
    cwd: "/w/a",
    relativeCwd: "",
    origin: "hub",
    holder: "host",
    state: "idle",
    stateSince: T,
    waitingFor: null,
    activity: { kind: "thinking", since: T, tool: null },
    live: true,
    pid: 1,
    backgroundId: null,
    backgroundState: null,
    startedAt: T,
    lastActivityAt: T,
    endReason: null,
    steer: { message: true, interrupt: false, continue: false, stop: true, reason: null },
    warning: null,
    attentionCount: 0,
    artifactCount: 0,
    subagentCounts: counts,
    alert: null,
    alertAt: null,
  });
  const flagged = sub("a1", {
    sessionId: "s2",
    state: "flagged_stuck",
    silentSince: "2026-12-02T09:53:00.000Z",
    inTool: null,
    episode: {
      episodeId: "epi_01J9Z3K5V7X8Y9Z0A1B2C3D4E1",
      silentSince: "2026-12-02T09:53:00.000Z",
      askedAt: null,
      askSkipped: null,
      flaggedAt: T,
      flagReason: "no_output",
      falseAlarm: false,
      endedAt: null,
      outcome: null,
    },
  });

  it("a row that is not selected shows the flag glyph, the counts and the flagged tree like a selected one", () => {
    for (const selected of [true, false]) {
      const out = renderToStaticMarkup(
        <SessionRow
          session={session("s2", { running: 2, silent: 1, flagged: 1 })}
          color="#E5484D"
          now={NOW}
          selected={selected}
          subagents={[flagged, sub("a2", { sessionId: "s2", state: "silent" })]}
        />,
      );
      expect(out).toContain('class="subagent-flag"');
      expect(out).toContain('class="subagent-quiet-dot"');
      expect(out).toContain(
        `${t("subagents.count", { n: 2 })} · позначено завислими: 1 · мовчать: 1`,
      );
      expect(out).toContain("завис? без виводу 9 хв");
      expect(out).toMatch(/<details[^>]* open=""/);
    }
  });

  it("a tree with only running subagents stays collapsed", () => {
    const out = renderToStaticMarkup(
      <SubagentTree sessionId="s1" now={NOW} subagents={[sub("a1")]} />,
    );
    expect(out).not.toContain(" open");
  });
});

describe("tree openness and ask result lifetime", () => {
  it("fixes `open` at the first render, so a recovery never removes it", () => {
    const render = (subagents: SubagentSummary[]) =>
      renderToStaticMarkup(<SubagentTree sessionId="s1" now={NOW} subagents={subagents} />);
    expect(render([sub("a1", { state: "silent", silentSince: T })])).toContain(' open=""');
    // A tree first rendered with only running subagents has no `open` attribute to lose.
    expect(render([sub("a1")])).not.toContain(" open");
  });

  it("keys the ask control by the silence episode, so a result does not outlive it", () => {
    const src = readFileSync(new URL("./SubagentTree.tsx", import.meta.url), "utf8");
    expect(src.replace(/\s+/g, " ")).toContain('key={subagent.episode?.episodeId ?? "none"}');
  });
});
