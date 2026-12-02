import type { Session, SubagentSummary } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { subagentPath } from "../router.ts";
import { SessionRow } from "./SessionRow.tsx";
import { SubagentTree, subagentActivityText, subagentCountText } from "./SubagentTree.tsx";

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
    expect(html).toContain("<summary>3 subagents</summary>");
    expect(html).toContain(">fg<");
    expect(html).toContain(">bg<");
    expect(html).toContain(">?<");
    expect(html).toContain("running Bash 2m");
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
    expect(html).toContain("finished");
    expect(html).toContain('<time dateTime="2026-12-02T10:01:00.000Z">1m ago</time>');
    expect(html).not.toContain("running Bash");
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
    expect(subagentCountText(1)).toBe("1 subagent");
    expect(subagentCountText(2)).toBe("2 subagents");
    expect(
      subagentActivityText(
        sub("a1", { activity: { kind: "calling_user", since: T, tool: null } }),
        NOW,
      ),
    ).toBe("calling user 2m");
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
    expect(withTree).toContain("1 subagent");
    expect(withTree.indexOf("Fix")).toBeLessThan(withTree.indexOf("1 subagent"));
    const without = renderToStaticMarkup(
      <SessionRow session={session} color="#E5484D" now={NOW} />,
    );
    expect(without).not.toContain("subagent");
  });
});
