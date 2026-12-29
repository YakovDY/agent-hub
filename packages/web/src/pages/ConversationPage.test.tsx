/**
 * The conversation panel's markup (E02 story 1, criteria 10 and 11): items in order, thinking,
 * tool calls and results collapsed, "load earlier", subagent links to their trace route,
 * agent content rendered inert, and the sidebar row and history "Open" links.
 */
import type {
  AttentionDetail,
  AttentionSummary,
  ConversationItem,
  Session,
  SessionHistoryItem,
} from "@agent-hub/contract";
import { COMPACTION_SUMMARY_PREFIX } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ApiError, NetworkError } from "../api/client.ts";
import { AttentionCard } from "../components/AttentionCard.tsx";
import { settingNamesOf } from "../components/composer-chip-model.ts";
import { SettingNamesContext } from "../components/project-models.ts";
import { SessionRow } from "../components/SessionRow.tsx";
import { t } from "../i18n/uk.ts";
import { parseConversationPath, sessionPath, subagentPath } from "../router.ts";
import {
  ConversationItems,
  ConversationStatus,
  ConversationStatusDetails,
  conversationFailureText,
  headerStatus,
  PinnedRequests,
  questionsLive,
  RestoreNotice,
  restoreNoticeShown,
  streamRefusedText,
} from "./ConversationPage.tsx";
import { leftRoster, shouldReloadOnAgedOut } from "./closeOnRemoval.ts";
import { HistoryList } from "./HistoryPage.tsx";

const T = "2026-12-01T10:00:00.000Z";
const SESSION = "11111111-1111-4111-8111-111111111111";

function item(itemId: string, extra: Partial<ConversationItem>): ConversationItem {
  return {
    itemId,
    kind: "assistant_text",
    at: T,
    agentId: null,
    parentToolUseId: null,
    cut: false,
    ...extra,
  };
}

const ITEMS: ConversationItem[] = [
  item("u:0", { kind: "user_text", origin: "elsewhere", text: "Run the **tests**" }),
  item("a:0", { kind: "thinking", thinking: { redacted: false, chars: 42 } }),
  item("a:1", {
    kind: "tool_call",
    tool: {
      toolUseId: "toolu_1",
      name: "Bash",
      inputPreview: '{"command":"npm test"}',
      filePaths: ["/p/a.ts"],
    },
  }),
  item("r:0", {
    kind: "tool_result",
    result: { toolUseId: "toolu_1", isError: true, summary: "1 failing" },
  }),
  item("s:0", {
    kind: "subagent_link",
    subagent: {
      toolUseId: "toolu_2",
      agentId: "a02a5e30b924c258c",
      agentType: "general-purpose",
      description: "Count files",
      status: "done",
    },
  }),
  item("s:1", {
    kind: "subagent_link",
    subagent: {
      toolUseId: "toolu_3",
      agentId: null,
      agentType: null,
      description: "Later",
      status: "running",
    },
  }),
  item("n:0", { kind: "system_notice", notice: { subtype: "interrupted" }, text: "stopped" }),
  item("x:0", { kind: "unrecognized", raw: { type: "attachment", subtype: null } }),
  item("z:0", {
    kind: "assistant_text",
    text: [
      "<script>alert(1)</script>",
      "[bad](javascript:alert(2)) ![pixel](https://t.example/p.gif)",
      "[good](https://example.com)",
    ].join("\n\n"),
  }),
];

function render(items = ITEMS, hasEarlier = false): string {
  return renderToStaticMarkup(
    <ConversationItems
      items={items}
      sessionId={SESSION}
      hasEarlier={hasEarlier}
      loadingEarlier={false}
      onLoadEarlier={() => {}}
    />,
  );
}

describe("conversation panel", () => {
  it("shows a progress update (FB-63) as muted Markdown text outside the actions group", () => {
    const html = render([
      item("a:0", {
        kind: "tool_call",
        tool: { toolUseId: "t", name: "Read", inputPreview: "{}" },
      }),
      item("a:1", { text: "Reading the **config**.", update: true }),
    ]);
    expect(html).toContain("item item-assistant item-update");
    expect(html).toContain("<strong>config</strong>");
    expect(html.indexOf("<strong>config</strong>")).toBeGreaterThan(html.lastIndexOf("</details>"));
  });

  it("lists the items in the core's order", () => {
    const html = render();
    const order = [...html.matchAll(/data-item-id="([^"]+)"/g)].map((m) => m[1]);
    // The thinking, call and result fold into one group; only the items carry an item id.
    expect(order).toEqual(["u:0", "a:0", "a:1", "r:0", "s:0", "s:1", "n:0", "x:0", "z:0"]);
    expect(html).toContain("<strong>tests</strong>");
  });

  it("collapses thinking, tool calls and results; thinking shows no text", () => {
    const html = render();
    const details = html.match(/<details[^>]*>/g) ?? [];
    expect(details).toHaveLength(5);
    expect(details.every((tag) => !/\sopen/.test(tag))).toBe(true);
    expect(html).toContain(`${t("conversation.thinking")} · 42 символи`);
    expect(html).toContain(`${t("conversation.tool")} · Bash`);
    expect(html).toContain("{&quot;command&quot;:&quot;npm test&quot;}");
    expect(html).toContain(`${t("conversation.result")} · помилка`);
    expect(html).toContain("/p/a.ts");
  });

  it("folds consecutive actions into one Actions group between the messages", () => {
    const html = render([
      item("u:0", { kind: "user_text", origin: "elsewhere", text: "go" }),
      item("a:0", { kind: "thinking", thinking: { redacted: false, chars: 1 } }),
      item("a:1", {
        kind: "tool_call",
        tool: { toolUseId: "t1", name: "Bash", inputPreview: "{}" },
      }),
      item("r:0", {
        kind: "tool_result",
        result: { toolUseId: "t1", isError: false, summary: "ok" },
      }),
      item("a:2", {
        kind: "tool_call",
        tool: { toolUseId: "t2", name: "Read", inputPreview: "{}" },
      }),
      item("z:0", { kind: "assistant_text", text: "done" }),
    ]);
    expect(html).toContain(t("conversation.actions", { n: 4 }));
    expect(html.match(/data-kind="actions"/g)).toHaveLength(1);
    expect(html).toContain(`${t("conversation.tool")} · Bash`);
    expect(html).toContain(t("conversation.result"));
    const order = [...html.matchAll(/data-kind="(\w+)"/g)].map((m) => m[1]);
    expect(order).toEqual([
      "day",
      "user_text",
      "actions",
      "thinking",
      "tool_call",
      "tool_result",
      "tool_call",
      "assistant_text",
    ]);
  });

  it("hides injected notes without splitting a group; folds command echoes and summaries", () => {
    const html = render([
      item("a:0", {
        kind: "tool_call",
        tool: { toolUseId: "t1", name: "Bash", inputPreview: "{}" },
      }),
      item("h:0", {
        kind: "user_text",
        text: '<agent-message from="a39abc">secret reply</agent-message>',
      }),
      item("h:1", { kind: "user_text", text: "<task-notification>done</task-notification>" }),
      item("c:0", {
        kind: "user_text",
        text: "<local-command-stdout>ok</local-command-stdout>",
      }),
      item("c:1", {
        kind: "user_text",
        text: "This session is being continued from a previous conversation that ran out",
      }),
      item("n:0", { kind: "system_notice", notice: { subtype: "interrupted" }, text: "stopped" }),
    ]);
    expect(html).not.toContain("secret reply");
    expect(html).not.toContain("task-notification");
    expect(html).not.toContain('data-item-id="h:');
    expect(html).toContain(t("conversation.actions", { n: 3 }));
    expect(html).toContain(t("conversation.command", { tag: "local-command-stdout" }));
    expect(html).toContain(t("conversation.compaction"));
    expect(html).toContain("[interrupted] stopped");
    const order = [...html.matchAll(/data-kind="(\w+)"/g)].map((m) => m[1]);
    expect(order.at(-1)).toBe("system_notice");
  });

  it("shows a session started with a command as the user's message, not as an action (FB-132)", () => {
    const html = render([
      item("u:0", {
        kind: "user_text",
        origin: "hub",
        author: "person",
        text: "<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>Check the **login** form</command-args>",
      }),
      item("a:0", { kind: "assistant_text", text: "Looking." }),
    ]);
    expect(html).toContain('<p class="typed-command">/review</p>');
    expect(html).toContain("<strong>login</strong>");
    expect(html).not.toContain("command-args");
    expect(html).not.toContain(t("conversation.actions", { n: 1 }));
  });

  it("shows the unsaved-reply gap as a muted Ukrainian notice (FB-52)", () => {
    const html = render([
      item("g:0", { kind: "system_notice", notice: { subtype: "reply_not_saved" } }),
    ]);
    expect(html).toContain("відповідь не збережена Claude Code");
    expect(html).not.toContain("[reply_not_saved]");
  });

  it("shows a context compaction as a quiet divider and keeps the summary folded (FB-93)", () => {
    const summary = `${COMPACTION_SUMMARY_PREFIX} Summary text`;
    const html = render([
      item("b:0", {
        kind: "system_notice",
        notice: { subtype: "compact_boundary" },
        at: "2026-12-01T10:04:00.000Z",
      }),
      item("s:0", { kind: "user_text", text: summary, origin: "hub" }),
    ]);
    expect(html).toContain(t("conversation.contextCompacted"));
    expect(html).toContain("item-divider");
    expect(html).not.toContain("[compact_boundary]");
    expect(html).toContain(t("conversation.compaction"));
    expect(html).not.toContain("item-user");
  });

  it("links subagents to their trace route; an unknown agent is plain text", () => {
    const html = render();
    expect(html).toContain(`href="${subagentPath(SESSION, "a02a5e30b924c258c")}"`);
    expect(html).toContain(t("conversation.subagentLabel", { label: "Count files" }));
    expect(html).toContain(
      `${t("conversation.subagentLabel", { label: "Later" })} ${t("conversation.traceNotYet")}`,
    );
  });

  it("shows a link streamed while running as done or failed once its result is held", () => {
    const link = (toolUseId: string) =>
      item(`l-${toolUseId}:0`, {
        kind: "subagent_link",
        subagent: {
          toolUseId,
          agentId: null,
          agentType: null,
          description: `Task ${toolUseId}`,
          status: "running",
        },
      });
    const result = (toolUseId: string, isError: boolean) =>
      item(`r-${toolUseId}:0`, {
        kind: "tool_result",
        result: { toolUseId, isError, summary: "x" },
      });
    const html = render([
      link("t-ok"),
      link("t-bad"),
      link("t-open"),
      result("t-ok", false),
      result("t-bad", true),
    ]);
    const chips = [...html.matchAll(/class="state-chip subagent-(\w+)">([^<]+)</g)].map((m) => [
      m[1],
      m[2],
    ]);
    expect(chips).toEqual([
      ["done", t("subagentLink.done")],
      ["failed", t("subagentLink.failed")],
      ["running", t("subagentLink.running")],
    ]);
    expect(html).toContain(
      `${t("conversation.subagentLabel", { label: "Task t-ok" })} ${t("conversation.traceReload")}`,
    );
    expect(html).toContain(
      `${t("conversation.subagentLabel", { label: "Task t-open" })} ${t("conversation.traceNotYet")}`,
    );
  });

  it("offers Reload in the session panel's status line", () => {
    const html = renderToStaticMarkup(
      <ConversationStatus
        state={{ live: true, truncated: false, stream: { status: "active", reason: null } }}
        onReload={() => {}}
      />,
    );
    expect(html).toContain(`${t("conversation.live")}${t("conversation.following")}`);
    expect(html).toContain(
      `<button type="button" class="link-button">${t("conversation.reload")}</button>`,
    );
  });

  it("shortens the status for row 2: live and following only, no Reload", () => {
    const html = renderToStaticMarkup(
      <ConversationStatus
        short
        inline
        state={{
          live: true,
          truncated: true,
          stream: { status: "refused", reason: "boom" },
        }}
        onReload={() => {}}
      />,
    );
    expect(html).toContain(t("conversation.live"));
    expect(html).not.toContain(t("conversation.reload"));
    expect(html).not.toContain(t("conversation.truncated"));
    expect(html).not.toContain("boom");
    expect(html).toMatch(/^<span /);
    const following = renderToStaticMarkup(
      <ConversationStatus
        short
        state={{ live: false, truncated: false, stream: { status: "active", reason: null } }}
        onReload={() => {}}
      />,
    );
    expect(following).toContain(`${t("conversation.notLive")}${t("conversation.following")}`);
  });

  it("moves truncation and Reload into the tools panel, and names a refused stream", () => {
    const details = renderToStaticMarkup(
      <ConversationStatusDetails state={{ truncated: true }} onReload={() => {}} />,
    );
    expect(details).toContain(t("conversation.truncatedNote"));
    expect(details).toContain(t("conversation.reload"));
    expect(
      renderToStaticMarkup(
        <ConversationStatusDetails state={{ truncated: false }} onReload={() => {}} />,
      ),
    ).not.toContain(t("conversation.truncatedNote"));
    expect(streamRefusedText({ stream: { status: "active", reason: null } })).toBeNull();
    expect(streamRefusedText({ stream: { status: "refused", reason: "boom" } })).toBe(
      "живі оновлення відхилено (boom)",
    );
  });

  it("shows notices and unrecognized items as text", () => {
    const html = render();
    expect(html).toContain("[interrupted] stopped");
    expect(html).toContain(t("conversation.unrecognized", { type: "attachment", sub: null }));
  });

  it("renders agent content inert: no script, no image, no javascript: link", () => {
    const html = render();
    expect(html).not.toMatch(/<script|<img|javascript:/i);
    expect(html).toContain(
      '<a href="https://example.com" target="_blank" rel="noopener noreferrer">',
    );
  });

  it("offers load earlier only while an older page exists", () => {
    expect(render(ITEMS, true)).toContain(`>${t("conversation.loadEarlier")}</button>`);
    expect(render(ITEMS, false)).not.toContain(t("conversation.loadEarlier"));
  });

  it("parses the session and subagent routes", () => {
    expect(parseConversationPath(sessionPath(SESSION))).toEqual({
      sessionId: SESSION,
      agentId: null,
    });
    expect(parseConversationPath(subagentPath(SESSION, "a1"))).toEqual({
      sessionId: SESSION,
      agentId: "a1",
    });
    expect(parseConversationPath("/sessions/")).toBeNull();
    expect(parseConversationPath("/sessions/%E0%A4%A")).toBeNull();
    expect(parseConversationPath("/projects/p/history")).toBeNull();
  });

  it("explains failures with the core's code", () => {
    expect(conversationFailureText(new ApiError(503, "transcript_unavailable", "x"))).toContain(
      "(transcript_unavailable)",
    );
    expect(conversationFailureText(new ApiError(404, "session_not_found", "x"))).toContain(
      "(session_not_found)",
    );
    expect(conversationFailureText(new NetworkError("x"))).toBe(t("errors.networkDown"));
  });

  it("opens a session from its sidebar row and from a history item", () => {
    const session: Session = {
      sessionId: SESSION,
      projectId: "prj_1",
      title: "Fix",
      cwd: "/x",
      relativeCwd: "",
      origin: "cli",
      holder: "none",
      state: "idle",
      stateSince: T,
      waitingFor: null,
      activity: { kind: "idle", since: T, tool: null },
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
      subagentCounts: { running: 0, silent: 0, flagged: 0 },
      alert: null,
      alertAt: null,
    };
    const row = renderToStaticMarkup(
      <SessionRow session={session} color="#E5484D" now={Date.parse(T)} selected />,
    );
    expect(row).toContain(`href="${sessionPath(SESSION)}"`);
    expect(row).toContain('aria-current="page"');
    const history: SessionHistoryItem = {
      sessionId: SESSION,
      projectId: "prj_1",
      title: null,
      relativeCwd: "",
      state: "asleep",
      removed: false,
      lastActivityAt: T,
      createdAt: null,
      origin: null,
      gitBranch: null,
    };
    const list = renderToStaticMarkup(
      <HistoryList
        items={[history]}
        now={Date.parse(T)}
        hasMore={false}
        loading={false}
        onLoadMore={() => {}}
      />,
    );
    // The title is the link to the conversation.
    expect(list).toMatch(
      new RegExp(`class="session-title" href="${sessionPath(SESSION)}"[^>]*>[^<]+</a>`),
    );
  });
});

function request(id: string, sessionId: string, extra: Partial<AttentionSummary> = {}) {
  return {
    id,
    sessionId,
    projectId: "prj_1",
    agentId: null,
    kind: "question",
    toolName: "AskUserQuestion",
    toolUseId: null,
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
  } satisfies AttentionSummary;
}

const QUESTION_DETAIL: AttentionDetail = {
  title: null,
  description: null,
  inputText: "",
  cut: false,
  questions: [
    {
      question: "Which <b>colour</b>?",
      header: null,
      multiSelect: false,
      options: [{ label: "Red", description: null }],
    },
  ],
  suggestions: [],
};

/** Stands in for the live `AttentionRequest` (it needs the roster store and the core). */
function stubCard(attention: readonly AttentionSummary[]) {
  return (id: string) => {
    const summary = attention.find((a) => a.id === id) as AttentionSummary;
    return (
      <AttentionCard
        summary={summary}
        detail={QUESTION_DETAIL}
        project={undefined}
        session={undefined}
        resolved={null}
        now={Date.parse(T)}
        busy={false}
        error={null}
        onAllow={() => {}}
        onDeny={() => {}}
        onAnswer={() => {}}
      />
    );
  };
}

describe("pinned requests (E03 story 3, criterion 7)", () => {
  it("pins every open request of the session, subagents' included, and nothing of other sessions", () => {
    const attention = [
      request("att_1", SESSION),
      request("att_2", SESSION, { agentId: "agent_1", kind: "permission", toolName: "Bash" }),
      request("att_3", "other-session"),
    ];
    const html = renderToStaticMarkup(
      <PinnedRequests
        sessionId={SESSION}
        attention={attention}
        renderRequest={stubCard(attention)}
      />,
    );
    expect(
      [...html.matchAll(/class="pinned-request" data-attention-id="([^"]+)"/g)].map((m) => m[1]),
    ).toEqual(["att_1", "att_2"]);
    // Question text is text, never markup.
    expect(html).toContain("Which &lt;b&gt;colour&lt;/b&gt;?");
    expect(html).not.toContain("<b>colour</b>");
  });

  it("shows the first request in full and collapses the others to one line each", () => {
    const attention = [request("att_1", SESSION), request("att_2", SESSION)];
    const html = renderToStaticMarkup(
      <PinnedRequests
        sessionId={SESSION}
        attention={attention}
        renderRequest={stubCard(attention)}
      />,
    );
    expect(html.match(/<details class="pinned-collapsed">/g)).toHaveLength(1);
    // The first card sits outside the details; the second one's card sits inside.
    const open = html.indexOf("<details");
    expect(html.indexOf('data-attention-id="att_1"')).toBeLessThan(open);
    expect(html.indexOf("</details>")).toBeGreaterThan(html.indexOf('data-attention-id="att_2"'));
    expect(html).toMatch(/<summary>Питання · AskUserQuestion · чекає /);
  });

  it("renders nothing once the request left the open list", () => {
    const attention = [request("att_1", SESSION)];
    expect(
      renderToStaticMarkup(
        <PinnedRequests
          sessionId={SESSION}
          attention={attention}
          renderRequest={stubCard(attention)}
        />,
      ),
    ).toContain("att_1");
    expect(renderToStaticMarkup(<PinnedRequests sessionId={SESSION} attention={[]} />)).toBe("");
  });
});

describe("setting-change items (FB-72 S2b)", () => {
  const tool = (id: string) =>
    item(id, { kind: "tool_call", tool: { toolUseId: id, name: "Read", inputPreview: "{}" } });
  const model = item("m:0", {
    kind: "setting_change",
    setting: { axis: "model", from: "claude-opus-5-5", to: "claude-sonnet-5-5", source: "hub" },
  });
  const effort = item("hub-setting-1:0", {
    kind: "setting_change",
    setting: { axis: "effort", from: "high", to: "low", source: "hub" },
  });

  it("renders a user-side note with Ukrainian words, outside any actions group", () => {
    const html = render([tool("t1"), model, effort, tool("t2")]);
    expect(html).toContain('class="item item-setting"');
    expect(html).toContain('role="note"');
    expect(html).toContain("Модель змінено:");
    expect(html).toContain("<b>Високе</b> → <b>Низьке</b>");
    // FB-75: the lead words in their own span (a narrow panel hides them), the time last.
    expect(html).toContain('<span class="setting-label">Зусилля змінено: </span>');
    expect(html).toMatch(/<\/span><time [^>]*class="item-time"[^>]*>[^<]+<\/time><\/div>/);
    expect(html).toContain("Зусилля змінено з Високе на Низьке");
    // Two actions groups around the two items; the items are never inside a group.
    expect(html.match(/<details class="item item-actions"/g)).toHaveLength(2);
    const items = [...html.matchAll(/data-kind="(\w+)"/g)].map((m) => m[1]);
    expect(items).toEqual([
      "day",
      "actions",
      "tool_call",
      "setting_change",
      "setting_change",
      "actions",
      "tool_call",
    ]);
  });

  it("names the default effort with its level as a quieter note, and puts the full text in the tooltip", () => {
    const back = item("hub-setting-2:0", {
      kind: "setting_change",
      setting: { axis: "effort", from: "high", to: null, source: "hub" },
    });
    const html = render([back]);
    // Without the project's list the level is unknown: the plain word only.
    expect(html).toContain("<b>Високе</b> → <b>Типове</b>");
    expect(html).not.toContain("setting-note");
    expect(html).toMatch(/title="Зусилля змінено: Високе → Типове · [^"]+"/);
    // With the list: "Типове" in bold, its level after it as the quieter note.
    const named = renderToStaticMarkup(
      <SettingNamesContext.Provider
        value={settingNamesOf({
          source: "listing",
          fetchedAt: null,
          models: [],
          defaultEffort: "high",
        })}
      >
        <ConversationItems
          items={[back]}
          sessionId={SESSION}
          hasEarlier={false}
          loadingEarlier={false}
          onLoadEarlier={() => {}}
        />
      </SettingNamesContext.Provider>,
    );
    expect(named).toContain('<b>Типове</b><span class="setting-note"> (Високе)</span>');
    expect(named).toMatch(/title="Зусилля змінено: Високе → Типове \(Високе\) · [^"]+"/);
  });
});

describe("RestoreNotice (FB-90)", () => {
  it("says the removed session still runs and offers the way back", () => {
    const html = renderToStaticMarkup(<RestoreNotice sessionId="s1" />);
    expect(html).toContain(t("conversation.removedLive"));
    expect(html).toContain(t("history.restore"));
  });
});

describe("restoreNoticeShown (FB-90)", () => {
  const page = { phase: "ready", live: true, removed: true } as const;
  const roster = { sessionId: "s" } as Session;

  it("shows only for a removed live session the live roster lacks", () => {
    expect(restoreNoticeShown(undefined, "live", page)).toBe(true);
    expect(restoreNoticeShown(roster, "live", page)).toBe(false);
    expect(restoreNoticeShown(undefined, "loading", page)).toBe(false);
    expect(restoreNoticeShown(undefined, "live", { ...page, removed: false })).toBe(false);
    expect(restoreNoticeShown(undefined, "live", { ...page, live: false })).toBe(false);
    expect(restoreNoticeShown(undefined, "live", { ...page, phase: "loading" })).toBe(false);
  });
});

describe("shouldReloadOnAgedOut (FB-90)", () => {
  const removed = (sessionId: string, reason: string) => ({
    type: "session.removed",
    data: { sessionId, projectId: "p", reason },
  });
  it("reloads only for the open session leaving with aged_out", () => {
    expect(shouldReloadOnAgedOut(removed("s", "aged_out"), "s")).toBe(true);
    expect(shouldReloadOnAgedOut(removed("s", "user"), "s")).toBe(false);
    expect(shouldReloadOnAgedOut(removed("x", "aged_out"), "s")).toBe(false);
    expect(shouldReloadOnAgedOut({ type: "session.added", data: {} }, "s")).toBe(false);
  });
});

describe("leftRoster (FB-90)", () => {
  it("is true only when the session goes from present to absent", () => {
    expect(leftRoster(true, false)).toBe(true);
    expect(leftRoster(true, true)).toBe(false);
    expect(leftRoster(false, false)).toBe(false);
    expect(leftRoster(false, true)).toBe(false);
  });
});

describe("headerStatus", () => {
  const page = {
    live: false,
    stream: { status: "active" as const, reason: null },
    truncated: false,
  };
  const word = (rosterSession: { live: boolean } | undefined, live: boolean) =>
    renderToStaticMarkup(
      <ConversationStatus
        state={headerStatus(rosterSession, { ...page, live })}
        onReload={() => {}}
        inline
        short
      />,
    );
  it("follows the roster after a continue or a stop, without a reload of the page", () => {
    expect(word({ live: true }, false)).toContain(">активна");
    expect(word({ live: false }, true)).toContain(">неактивна");
  });
  it("keeps the page's word for a session the roster lacks", () => {
    expect(word(undefined, true)).toContain(">активна");
    expect(word(undefined, false)).toContain(">неактивна");
  });
});

describe("questionsLive (FB-85)", () => {
  it("follows the roster: loaded not live, then continued", () => {
    expect(questionsLive(null, { live: true }, false)).toBe(true);
  });
  it("follows the roster: loaded live, then stopped", () => {
    expect(questionsLive(null, { live: false }, true)).toBe(false);
  });
  it("falls back to the page flag without a roster session and for a subagent trace", () => {
    expect(questionsLive(null, undefined, true)).toBe(true);
    expect(questionsLive(null, undefined, false)).toBe(false);
    expect(questionsLive("agent-1", { live: true }, false)).toBe(false);
  });
});
