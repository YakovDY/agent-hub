import type { SessionHistoryItem } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ApiError, NetworkError } from "../api/client.ts";
import { t } from "../i18n/uk.ts";
import { absoluteTime, HistoryList, historyFailureText, parseHistoryPath } from "./HistoryPage.tsx";

const T = "2026-12-01T10:00:00.000Z";
const NOW = Date.parse(T) + 3 * 3_600_000;

function item(sessionId: string, extra: Partial<SessionHistoryItem> = {}): SessionHistoryItem {
  return {
    sessionId,
    projectId: "prj_1",
    title: null,
    relativeCwd: "",
    state: "asleep",
    removed: false,
    lastActivityAt: T,
    createdAt: null,
    origin: null,
    gitBranch: null,
    ...extra,
  };
}

function render(items: SessionHistoryItem[], hasMore = false, loading = false): string {
  return renderToStaticMarkup(
    <HistoryList
      items={items}
      now={NOW}
      hasMore={hasMore}
      loading={loading}
      onLoadMore={() => {}}
    />,
  );
}

describe("history view", () => {
  it("renders titles as text, else the short id; relative cwd, state and branch", () => {
    const html = render([
      item("abcdef0123456789", { title: '<img src=x onerror="alert(1)">', relativeCwd: "pkg/a" }),
      item("0123456789abcdef", { state: "ended", gitBranch: "main" }),
    ]);
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(html).toContain(">01234567<");
    expect(html).toContain(">pkg/a<");
    expect(html).toContain(">./<");
    expect(html).toContain(`class="state-chip state-ended">${t("state.ended")}<`);
    expect(html).toContain(" · main");
  });

  it("shows relative and absolute time together", () => {
    const html = render([item("s1")]);
    expect(html).toContain(
      `<time dateTime="${T}">${t("history.ago", { since: "3 год" })} · ${absoluteTime(T)}</time>`,
    );
  });

  it("tags removed items", () => {
    expect(render([item("s1", { removed: true })])).toContain(
      `<span class="tag removed">${t("history.removed")}</span>`,
    );
    expect(render([item("s1")])).not.toContain(`${t("history.removed")}</span>`);
  });

  it("offers load more only while the core reports a next page", () => {
    expect(render([item("s1")], true)).toContain(`>${t("history.loadMore")}</button>`);
    expect(render([item("s1")], true, true)).toContain("disabled");
    expect(render([item("s1")], false)).not.toContain("<button");
  });

  it("parses the route", () => {
    expect(parseHistoryPath("/projects/prj_01ABC/history")).toBe("prj_01ABC");
    expect(parseHistoryPath("/projects/prj_01ABC/history/")).toBe("prj_01ABC");
    expect(parseHistoryPath("/projects/prj%2Fx/history")).toBe("prj/x");
    expect(parseHistoryPath("/projects/%E0%A4%A/history")).toBeNull();
    expect(parseHistoryPath("/projects//history")).toBeNull();
    expect(parseHistoryPath("/settings")).toBeNull();
  });

  it("explains 404 and 503 by code", () => {
    expect(historyFailureText(new ApiError(404, "project_not_found", "m"))).toContain(
      "не зареєстровано",
    );
    expect(historyFailureText(new ApiError(503, "history_unavailable", "m"))).toContain(
      "(history_unavailable)",
    );
    expect(historyFailureText(new NetworkError("x"))).toBe(t("errors.networkDown"));
  });
});
