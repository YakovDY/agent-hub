import type { SessionHistoryItem } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ApiError, NetworkError } from "../api/client.ts";
import { formatDayHeading } from "../i18n/format.ts";
import { t } from "../i18n/uk.ts";
import { agentNameShown, effectiveProviders, providerOf } from "../providers/capabilities.ts";
import { BARE_INFO, FULL_INFO } from "../testing/provider-fixtures.ts";
import { restoreAndOpen, runRestoreAction } from "./continueFailure.ts";
import {
  absoluteTime,
  filterHistory,
  groupByDay,
  HistoryList,
  historyFailureText,
  historyMenu,
  incompleteNotice,
  parseHistoryPath,
  rowAgent,
  rowTime,
  sourcesChanged,
} from "./HistoryPage.tsx";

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
    expect(html).toContain(`class="state-chip state-ended">${t("state.ended")}<`);
    expect(html).toContain("./ · main");
  });

  it("shows the clock for today with the full date-time in the tooltip", () => {
    const html = render([item("s1")]);
    expect(html).toContain(
      `<time class="history-time" dateTime="${T}" title="${absoluteTime(T)}">`,
    );
    expect(html).toContain(`>${rowTime(T, NOW)}</time>`);
  });

  it("has no visible Open or Continue text; the title is the link and the menu is closed", () => {
    const html = render([item("s1", { title: "Old work" })]);
    expect(html).toContain(`<a class="session-title" href="/sessions/s1"`);
    expect(html).not.toContain(`>${t("history.open")}<`);
    expect(html).not.toContain(`>${t("history.continue")}<`);
    expect(html).toContain('class="dropbutton dropbutton-menuonly row-menu"');
    expect(html).toContain(`aria-label="${t("session.moreActions", { name: "Old work" })}"`);
  });

  it("clamps nothing in markup but keeps the full 110-character name in the tooltip", () => {
    const long = "x".repeat(110);
    const html = render([item("s1", { title: long, relativeCwd: "web" })]);
    expect(html).toContain(`title="${long}\nweb"`);
  });

  it("groups rows under Today, Yesterday and a dated header", () => {
    const day = 86_400_000;
    const html = render([
      item("a", { lastActivityAt: new Date(NOW - 1000).toISOString() }),
      item("b", { lastActivityAt: new Date(NOW - day).toISOString() }),
      item("c", { lastActivityAt: new Date(NOW - 5 * day).toISOString() }),
    ]);
    const heads = [...html.matchAll(/<h3 class="history-day">([^<]*)<\/h3>/g)].map((m) => m[1]);
    expect(heads[0]).toBe(t("history.today"));
    expect(heads[1]).toBe(t("history.yesterday"));
    expect(heads[2]).toBe(formatDayHeading(NOW - 5 * day));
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
    expect(render([item("s1")], false)).not.toContain(t("history.loadMore"));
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

describe("history filter and search", () => {
  const items = [
    item("a", { title: "Fix Checkout", state: "asleep", relativeCwd: "web" }),
    item("b", { title: "Other", state: "ended", relativeCwd: "api/checkout" }),
    item("c", { title: null, state: "ended" }),
  ];

  it("narrows by state", () => {
    expect(filterHistory(items, "asleep", "").map((i) => i.sessionId)).toEqual(["a"]);
    expect(filterHistory(items, "ended", "").map((i) => i.sessionId)).toEqual(["b", "c"]);
    expect(filterHistory(items, "all", "")).toHaveLength(3);
  });

  it("searches title and folder, ignoring case; the fallback title counts", () => {
    expect(filterHistory(items, "all", "CHECKOUT").map((i) => i.sessionId)).toEqual(["a", "b"]);
    expect(filterHistory(items, "all", "proj ·", "Proj").map((i) => i.sessionId)).toEqual(["c"]);
    expect(filterHistory(items, "ended", "checkout").map((i) => i.sessionId)).toEqual(["b"]);
    expect(filterHistory(items, "all", "zzz")).toEqual([]);
  });

  it("groups consecutive items of one local day", () => {
    const groups = groupByDay(
      [items[0] as SessionHistoryItem, items[1] as SessionHistoryItem],
      NOW,
    );
    expect(groups).toHaveLength(1);
    expect(groups[0]?.items).toHaveLength(2);
  });
});

describe("history row menu (FB-90)", () => {
  const actions = { onContinue: () => {}, onRestore: () => {} };
  const labels = (i: SessionHistoryItem) => historyMenu(i, "/s/x", actions).map((m) => m.label);

  it("offers Open and Continue for a plain session, no restore", () => {
    expect(labels(item("a"))).toEqual([t("history.open"), t("history.continueMenu")]);
  });

  it("a removed not-live session also offers the way back", () => {
    expect(labels(item("a", { removed: true }))).toEqual([
      t("history.open"),
      t("history.continueMenu"),
      t("history.restore"),
    ]);
  });

  it("a removed session that still runs has the restore instead of Continue", () => {
    expect(labels(item("a", { removed: true, live: true }))).toEqual([
      t("history.open"),
      t("history.restore"),
    ]);
  });

  it("marks a session that still runs discreetly", () => {
    const html = render([item("a", { removed: true, live: true })]);
    expect(html).toContain(t("history.stillRuns"));
    expect(render([item("b", { removed: true })])).not.toContain(t("history.stillRuns"));
  });
});

describe("restore wiring (FB-90)", () => {
  it("opens the session only after the command was accepted", async () => {
    const calls: string[] = [];
    await restoreAndOpen(
      async () => {
        calls.push("command");
      },
      () => calls.push("open"),
    );
    expect(calls).toEqual(["command", "open"]);
  });

  it("a refused command opens nothing and rejects", async () => {
    const open = vi.fn();
    await expect(
      restoreAndOpen(() => Promise.reject(new ApiError(404, "session_not_found", "x")), open),
    ).rejects.toBeInstanceOf(ApiError);
    expect(open).not.toHaveBeenCalled();
  });

  it("the menu action clears the failure flag, then sets it on a refusal", async () => {
    const flags: boolean[] = [];
    runRestoreAction(
      () => Promise.reject(new Error("no")),
      (f) => flags.push(f),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(flags).toEqual([false, true]);
    flags.length = 0;
    runRestoreAction(
      () => Promise.resolve(),
      (f) => flags.push(f),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(flags).toEqual([false]);
  });
});

describe("several agents in the history (FB-49 P14)", () => {
  const claude = { ...FULL_INFO, id: "claude", name: "Claude Code" };
  const ref = {
    ...FULL_INFO,
    id: "ref",
    name: "Reference",
    capabilities: { ...FULL_INFO.capabilities, continue: true as const, history: true as const },
  };
  const noContinue = {
    ...BARE_INFO,
    id: "plain",
    name: "Plain",
    capabilities: { sessions: true as const },
  };
  const many = effectiveProviders([claude, ref, noContinue]);

  function withProviders(items: SessionHistoryItem[], providers: typeof many | undefined) {
    return renderToStaticMarkup(
      <HistoryList
        items={items}
        now={NOW}
        hasMore={false}
        loading={false}
        onLoadMore={() => {}}
        providers={providers}
      />,
    );
  }

  it("tags each row with its agent only while several agents are connected", () => {
    const rows = [item("ref:s1", { provider: "ref" }), item("s2")];
    const html = withProviders(rows, many);
    expect(html).toContain('<span class="tag agent-tag">Reference</span>');
    // An absent provider is the default one, not the first of the list.
    expect(html).toContain('<span class="tag agent-tag">Claude Code</span>');
    expect(withProviders(rows, effectiveProviders([claude]))).not.toContain("agent-tag");
    expect(withProviders(rows, undefined)).not.toContain("agent-tag");
  });

  it("one rule names the agent for history rows and request cards", () => {
    expect(agentNameShown(many, providerOf(many, { provider: "ref" }))).toBe("Reference");
    expect(agentNameShown(many, providerOf(many, undefined))).toBe("Claude Code");
    const one = effectiveProviders([claude]);
    expect(agentNameShown(one, providerOf(one, undefined))).toBeUndefined();
    expect(agentNameShown(undefined, providerOf(one, undefined))).toBeUndefined();
    expect(rowAgent(many, item("ref:s1", { provider: "ref" })).name).toBe("Reference");
  });

  it("offers continue only for an agent that declares it", () => {
    expect(rowAgent(many, item("plain:s1", { provider: "plain" })).canContinue).toBe(false);
    expect(rowAgent(many, item("ref:s1", { provider: "ref" })).canContinue).toBe(true);
    expect(rowAgent(many, item("s2")).name).toBe("Claude Code");
    expect(rowAgent(undefined, item("s2")).canContinue).toBe(true);
  });

  it("words the incomplete lines by agent, failed and still being read apart", () => {
    expect(incompleteNotice(many, ["ref"], [])).toEqual({
      failed: t("history.incompleteFailed", { names: "Reference" }),
      reading: null,
    });
    expect(incompleteNotice(many, ["ref", "plain"], ["plain"])).toEqual({
      failed: t("history.incompleteFailed", { names: "Reference" }),
      reading: t("history.incompleteLoading", { names: "Plain" }),
    });
    expect(incompleteNotice(many, [], [])).toEqual({ failed: null, reading: null });
    expect(t("history.incompleteFailed", { names: "A" })).toBe(
      "Історія неповна: не вдалося прочитати сесії — A.",
    );
  });

  it("a later page read with other sources reloads from page 1", () => {
    expect(sourcesChanged("c1", '[["ref"],[]]', "[[],[]]")).toBe(true);
    expect(sourcesChanged("c1", "[[],[]]", "[[],[]]")).toBe(false);
    expect(sourcesChanged(null, '[["ref"],[]]', "[[],[]]")).toBe(false);
  });
});
