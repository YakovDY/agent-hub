/**
 * The attention list, the request card, the sidebar link and the row mark (E03 story 1,
 * criteria 7 and 9): agent text renders as text, suggestions become buttons only when the core
 * offered them, a card resolved while shown fades with who answered.
 */
import type { AttentionDetail, AttentionSummary, Project, Session } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ApiError, NetworkError } from "../api/client.ts";
import { t } from "../i18n/uk.ts";
import { AttentionList } from "../pages/AttentionPage.tsx";
import { AttentionLink } from "../pages/HomePage.tsx";
import { attentionPath, parseAttentionPath } from "../router.ts";
import {
  AttentionCard,
  type AttentionCardProps,
  attentionFailureText,
  resolvedText,
} from "./AttentionCard.tsx";
import { SessionRow } from "./SessionRow.tsx";

const T = "2026-12-01T10:00:00.000Z";
const NOW = Date.parse(T) + 3 * 60_000;

function project(n: number, color: string): Project {
  return {
    projectId: `prj_${n}`,
    name: `Project ${n}`,
    rootPath: `/x/p${n}`,
    color,
    active: true,
    createdAt: T,
    updatedAt: T,
  };
}

function session(sessionId: string, projectId: string, title: string | null): Session {
  return {
    sessionId,
    projectId,
    title,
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
  };
}

function summary(extra: Partial<AttentionSummary> = {}): AttentionSummary {
  return {
    id: "att_01J9Z3K5V7X8Y9Z0A1B2C3D4E1",
    sessionId: "s1",
    projectId: "prj_1",
    agentId: null,
    kind: "permission",
    toolName: "Bash",
    toolUseId: "toolu_1",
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
  };
}

const DETAIL: AttentionDetail = {
  title: null,
  description: "Claude wants to <b>run</b> a command",
  inputText: "echo '<script>alert(1)</script>' > out.html",
  cut: false,
  questions: [],
  suggestions: [{ suggestionId: "sug_0", label: "Allow all edits for this session" }],
};

function card(extra: Partial<AttentionCardProps> = {}): string {
  return renderToStaticMarkup(
    <AttentionCard
      summary={summary()}
      detail={DETAIL}
      project={project(1, "#E5484D")}
      session={session("s1", "prj_1", "Fix the build")}
      resolved={null}
      now={NOW}
      busy={false}
      error={null}
      onAllow={() => {}}
      onDeny={() => {}}
      onAnswer={() => {}}
      {...extra}
    />,
  );
}

function buttons(html: string): string[] {
  return [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1] ?? "");
}

describe("untitled session label (FB-5)", () => {
  it("shows the project name exactly once", () => {
    const html = card({ session: session("abcdef0123", "prj_1", null) });
    expect(html.match(/Project 1/g)).toHaveLength(1);
    expect(html).toContain("Project 1 · abcdef01");
    expect(card()).toContain("Fix the build");
    expect(card().match(/Project 1/g)).toHaveLength(1);
  });
});

describe("attention routes", () => {
  it("parses /attention and /attention/:attentionId", () => {
    expect(attentionPath()).toBe("/attention");
    expect(attentionPath("att_1")).toBe("/attention/att_1");
    expect(parseAttentionPath("/attention")).toEqual({ attentionId: null });
    expect(parseAttentionPath("/attention/att_1")).toEqual({ attentionId: "att_1" });
    expect(parseAttentionPath("/sessions/s1")).toBeNull();
  });
});

describe("attention list (criterion 7)", () => {
  it("lists open requests of two projects oldest first with colour, title, kind, tool and wait", () => {
    const p1 = project(1, "#E5484D");
    const p2 = project(2, "#46A758");
    const html = renderToStaticMarkup(
      <AttentionList
        attention={[
          summary({
            id: "att_01J9Z3K5V7X8Y9Z0A1B2C3D4E2",
            sessionId: "s2",
            projectId: "prj_2",
            toolName: "Write",
            openedAt: "2026-12-01T10:01:00.000Z",
          }),
          summary(),
        ]}
        projects={[p1, p2]}
        sessions={[session("s1", "prj_1", "Fix the build"), session("s2", "prj_2", "Docs")]}
        now={NOW}
      />,
    );
    expect(html.indexOf("Fix the build")).toBeLessThan(html.indexOf("Docs"));
    expect(html).toContain("--project-color:#E5484D");
    expect(html).toContain("--project-color:#46A758");
    const permission = t("attention.kind.permission");
    const waiting = t("attention.waiting");
    expect(html).toContain(`${permission} · Bash · ${waiting}`);
    expect(html).toContain(`${permission} · Write · ${waiting}`);
    expect(html).toContain(">3 хв</time>");
    expect(html).toContain('href="/attention/att_01J9Z3K5V7X8Y9Z0A1B2C3D4E1"');
  });

  it("says so when nothing waits", () => {
    expect(
      renderToStaticMarkup(<AttentionList attention={[]} projects={[]} sessions={[]} now={NOW} />),
    ).toContain(t("attention.empty"));
  });
});

describe("request card (criteria 7, 9)", () => {
  it("shows the description and the input as text, a <script> literally", () => {
    const html = card();
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<b>run</b>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("Claude wants to &lt;b&gt;run&lt;/b&gt; a command");
    expect(html).toMatch(/<pre class="attention-input">echo /);
    expect(html).toContain("Fix the build");
    expect(html).toContain("--project-color:#E5484D");
  });

  it("offers Allow, one button per session suggestion, and Deny with an optional message", () => {
    const html = card();
    expect(buttons(html)).toEqual([
      t("attention.allow"),
      "Allow all edits for this session",
      t("attention.deny"),
    ]);
    expect(html).toContain(`placeholder="${t("attention.denyPlaceholder")}"`);
    // No suggestion offered: no suggestion button.
    expect(buttons(card({ detail: { ...DETAIL, suggestions: [] } }))).toEqual([
      t("attention.allow"),
      t("attention.deny"),
    ]);
  });

  it("offers no session suggestions on the plugin route (story 3.4)", () => {
    expect(buttons(card({ summary: summary({ channel: "route" }) }))).toEqual([
      t("attention.allow"),
      t("attention.deny"),
    ]);
  });

  it("names the subagent that asked", () => {
    expect(card({ summary: summary({ agentId: "agent_sub_1" }) })).toContain(
      t("attention.subagent", { id: "agent_sub_1" }),
    );
    expect(card()).not.toContain("субагент");
  });

  it("fades with who answered when it resolves while shown", () => {
    const answered = card({
      resolved: summary({
        state: "answered_in_hub",
        answerable: false,
        decision: "allow",
        resolvedBy: "hub",
        deviceName: "Phone",
      }),
    });
    expect(answered).toContain('class="attention-card resolved"');
    expect(answered).toContain(t("attention.resolved.answeredInHub", { device: "Phone" }));
    expect(buttons(answered)).toEqual([]);
    expect(answered).not.toContain("&lt;script&gt;");
    expect(card({ resolved: summary({ state: "gone", resolvedBy: "interrupt" }) })).toContain(
      t("attention.resolved.gone"),
    );
    expect(resolvedText(summary({ state: "answered_elsewhere" }))).toBe(
      t("attention.resolved.answeredElsewhere"),
    );
  });

  it("disables the buttons while an answer is in flight and shows the error per code", () => {
    const html = card({
      busy: true,
      error: attentionFailureText(new ApiError(409, "already_resolved", "x")),
    });
    expect(html.match(/<button[^>]*disabled=""/g)).toHaveLength(3);
    expect(html).toContain("На цей запит уже відповіли або його закрили (already_resolved).");
    expect(attentionFailureText(new ApiError(502, "channel_failed", "x"))).toBe(
      "Хост агента не прийняв відповідь; спробуйте ще раз (channel_failed).",
    );
    expect(attentionFailureText(new ApiError(400, "bad_request", "x"))).toContain("(bad_request)");
    expect(attentionFailureText(new NetworkError("x"))).toBe(t("errors.networkDown"));
  });
});

describe("sidebar attention (criterion 1)", () => {
  it("shows Attention (n) and the row mark while requests wait", () => {
    expect(renderToStaticMarkup(<AttentionLink count={2} />)).toContain(
      t("attention.heading", { n: 2 }),
    );
    const marked = renderToStaticMarkup(
      <SessionRow session={session("s1", "prj_1", "Fix")} color="#E5484D" now={NOW} />,
    );
    expect(marked).toContain('class="attention-mark"');
    expect(marked).toContain(t("session.waitingForAnswer", { n: 1 }));
    const clear = renderToStaticMarkup(
      <SessionRow
        session={{ ...session("s1", "prj_1", "Fix"), attentionCount: 0 }}
        color="#E5484D"
        now={NOW}
      />,
    );
    expect(clear).not.toContain("attention-mark");
  });

  it("marks a waiting question with ? and a permission with !", () => {
    const row = (waitingFor: string) =>
      renderToStaticMarkup(
        <SessionRow
          session={{ ...session("s1", "prj_1", "Fix"), waitingFor }}
          color="#E5484D"
          now={NOW}
        />,
      );
    expect(row("question")).toMatch(/attention-mark[^>]*>\? 1</);
    expect(row("input_needed")).toMatch(/attention-mark[^>]*>\? 1</);
    expect(row("permission_prompt")).toMatch(/attention-mark[^>]*>! 1</);
  });
});

describe("question card (E03 story 3)", () => {
  const QUESTION_DETAIL: AttentionDetail = {
    title: null,
    description: null,
    inputText: "",
    cut: false,
    questions: [
      {
        question: "Which <b>colour</b>?",
        header: "Colour",
        multiSelect: false,
        options: [
          { label: "Red <i>x</i>", description: "warm <script>1</script>" },
          { label: "Blue", description: null },
        ],
      },
      {
        question: "Sizes?",
        header: null,
        multiSelect: true,
        options: [{ label: "S", description: null }],
      },
    ],
    suggestions: [],
  };
  const q = (extra: Partial<AttentionCardProps> = {}) =>
    card({
      summary: summary({ kind: "question", toolName: "AskUserQuestion" }),
      detail: QUESTION_DETAIL,
      ...extra,
    });

  it("renders the form as text: radios or checkboxes, Other, Submit disabled, Decline", () => {
    const html = q();
    expect(html).not.toContain("<b>colour</b>");
    expect(html).not.toContain("<script>");
    expect(html).toContain("Which &lt;b&gt;colour&lt;/b&gt;?");
    expect(html).toContain("Red &lt;i&gt;x&lt;/i&gt;");
    expect(html).toContain("warm &lt;script&gt;1&lt;/script&gt;");
    expect(html).toContain('type="radio"');
    expect(html).toContain('type="checkbox"');
    expect(html).toContain(t("attention.question.other"));
    expect(buttons(html)).toEqual([
      t("attention.question.submit"),
      t("attention.question.decline"),
    ]);
    expect(html).toMatch(
      new RegExp(`<button type="submit" disabled="">${t("attention.question.submit")}`),
    );
    expect(html).not.toContain(t("attention.allow"));
    expect(html).not.toContain(t("attention.deny"));
  });

  it("disables the controls and says where to answer when the hub cannot", () => {
    const html = q({
      summary: summary({
        kind: "question",
        toolName: "AskUserQuestion",
        channel: "none",
        answerable: false,
        answerAt: "phpstorm",
      }),
      detail: { ...QUESTION_DETAIL, questions: [] },
    });
    expect(html).toContain(
      t("attention.question.cannotAnswer", { where: t("attention.answerAt.phpstorm") }),
    );
    expect(html).toMatch(
      new RegExp(`<button type="submit" disabled="">${t("attention.question.submit")}`),
    );
    expect(html).toMatch(
      new RegExp(`<button type="button" disabled="">${t("attention.question.decline")}`),
    );
  });
});
