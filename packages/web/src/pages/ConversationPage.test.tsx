/**
 * The conversation panel's markup (E02 story 1, criteria 10 and 11): items in order, thinking,
 * tool calls and results collapsed, "load earlier", subagent links to their trace route,
 * agent content rendered inert, and the sidebar row and history "Open" links.
 */
import type { ConversationItem, Session, SessionHistoryItem } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ApiError, NetworkError } from "../api/client.ts";
import { SessionRow } from "../components/SessionRow.tsx";
import { parseConversationPath, sessionPath, subagentPath } from "../router.ts";
import {
  ConversationItems,
  ConversationStatus,
  conversationFailureText,
} from "./ConversationPage.tsx";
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
  it("lists the items in the core's order", () => {
    const html = render();
    const order = [...html.matchAll(/data-item-id="([^"]+)"/g)].map((m) => m[1]);
    expect(order).toEqual(ITEMS.map((i) => i.itemId));
    expect(html).toContain("<strong>tests</strong>");
  });

  it("collapses thinking, tool calls and results; thinking shows no text", () => {
    const html = render();
    const details = html.match(/<details[^>]*>/g) ?? [];
    expect(details).toHaveLength(3);
    expect(details.every((tag) => !/\sopen/.test(tag))).toBe(true);
    expect(html).toContain("Thinking · 42 chars");
    expect(html).toContain("Tool · Bash");
    expect(html).toContain("{&quot;command&quot;:&quot;npm test&quot;}");
    expect(html).toContain("Result · error");
    expect(html).toContain("/p/a.ts");
  });

  it("links subagents to their trace route; an unknown agent is plain text", () => {
    const html = render();
    expect(html).toContain(`href="${subagentPath(SESSION, "a02a5e30b924c258c")}"`);
    expect(html).toContain("Subagent · Count files");
    expect(html).toContain("Subagent · Later (trace not available yet)");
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
    const chips = [...html.matchAll(/class="state-chip subagent-(\w+)">(\w+)</g)].map((m) => [
      m[1],
      m[2],
    ]);
    expect(chips).toEqual([
      ["done", "done"],
      ["failed", "failed"],
      ["running", "running"],
    ]);
    expect(html).toContain("Subagent · Task t-ok (reload to open its trace)");
    expect(html).toContain("Subagent · Task t-open (trace not available yet)");
  });

  it("offers Reload in the session panel's status line", () => {
    const html = renderToStaticMarkup(
      <ConversationStatus
        state={{ live: true, truncated: false, stream: { status: "active", reason: null } }}
        onReload={() => {}}
      />,
    );
    expect(html).toContain("live · following");
    expect(html).toContain('<button type="button" class="link-button">Reload</button>');
  });

  it("shows notices and unrecognized items as text", () => {
    const html = render();
    expect(html).toContain("[interrupted] stopped");
    expect(html).toContain("Unrecognized item (attachment)");
  });

  it("renders agent content inert: no script, no image, no javascript: link", () => {
    const html = render();
    expect(html).not.toMatch(/<script|<img|javascript:/i);
    expect(html).toContain(
      '<a href="https://example.com" target="_blank" rel="noopener noreferrer">',
    );
  });

  it("offers load earlier only while an older page exists", () => {
    expect(render(ITEMS, true)).toContain(">Load earlier</button>");
    expect(render(ITEMS, false)).not.toContain("Load earlier");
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
    expect(conversationFailureText(new NetworkError("x"))).toBe("The core is not reachable.");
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
    expect(list).toMatch(new RegExp(`href="${sessionPath(SESSION)}"[^>]*>Open</a>`));
  });
});
