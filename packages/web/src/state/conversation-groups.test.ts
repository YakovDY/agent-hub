import type { ConversationItem } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import { classifyItem, groupItems, indexQuestions, visibleItems } from "./conversation-groups.ts";

function item(itemId: string, extra: Partial<ConversationItem>): ConversationItem {
  return {
    itemId,
    kind: "assistant_text",
    at: "2026-12-01T10:00:00.000Z",
    agentId: null,
    parentToolUseId: null,
    cut: false,
    ...extra,
  };
}
const user = (id: string, text: string) => item(id, { kind: "user_text", text });
const tool = (id: string) => item(id, { kind: "tool_call" });

describe("classifyItem", () => {
  it("keeps a progress update (FB-63) a message between tool calls", () => {
    const update = item("n", { text: "Reading the config.", update: true });
    expect(classifyItem(update)).toBe("message");
    expect(groupItems([tool("t1"), update, tool("t2")]).map((g) => g.type)).toEqual([
      "actions",
      "item",
      "actions",
    ]);
  });

  it("hides machine-injected notes", () => {
    for (const text of [
      '<agent-message from="a39">x</agent-message>',
      "<task-notification>x",
      "<system-reminder>x",
      "<user-prompt-submit-hook>x",
      "<local-command-caveat>x",
    ]) {
      expect(classifyItem(user("u", text))).toBe("hidden");
    }
  });

  it("hides what another agent sent (FB-3 follow-up): the marker, or the report's first line", () => {
    const report =
      'Another Claude session sent a message:\n<agent-message from="a1">x</agent-message>';
    const marked = item("m", { kind: "user_text", text: "plain words, no tag", peer: true });
    expect(classifyItem(marked)).toBe("hidden");
    expect(classifyItem(user("r", report))).toBe("hidden");
    const answer = item("ans", { text: "Thanks, noted." });
    expect(
      groupItems([user("u0", "hi"), marked, user("r", report), answer]).map((g) => g.type),
    ).toEqual(["item", "item"]);
    // Typed by a person: quotes the tag, or has the sentence elsewhere.
    expect(classifyItem(user("t1", 'why is <agent-message from="a1"> shown?'))).toBe("message");
    expect(classifyItem(user("t2", `see: ${report}`))).toBe("message");
    // Another origin kind carries no `peer` mark: a person's text stays.
    expect(classifyItem(item("h", { kind: "user_text", text: "hi", origin: "elsewhere" }))).toBe(
      "message",
    );
  });

  it("hides the hub's status asks (FB-87) but keeps the agent's answer", () => {
    const ask = item("ask", {
      kind: "user_text",
      text: "Status check",
      origin: "hub",
      statusAsk: true,
    });
    const answer = item("ans", { text: "All fine." });
    expect(classifyItem(ask)).toBe("hidden");
    expect(groupItems([user("u0", "hi"), ask, answer]).map((g) => g.type)).toEqual([
      "item",
      "item",
    ]);
    // The same text typed by a person is not marked, so it stays.
    expect(classifyItem(user("u", "Status check"))).toBe("message");
  });

  it("folds command echoes and the compaction summary into actions", () => {
    // FB-132: a typed command is the person's message; its output is not.
    expect(classifyItem(user("u", "<command-name>/clear</command-name>"))).toBe("message");
    expect(classifyItem(user("u", "<local-command-stdout>ok</local-command-stdout>"))).toBe(
      "action",
    );
    expect(classifyItem(user("u", "<local-command-stdout>x"))).toBe("action");
    expect(
      classifyItem(user("u", "This session is being continued from a previous conversation")),
    ).toBe("action");
  });

  it("keeps typed text, assistant text, links and interrupts in the main flow", () => {
    expect(classifyItem(user("u", "hello"))).toBe("message");
    expect(classifyItem(item("a", { kind: "assistant_text", text: "x" }))).toBe("message");
    expect(classifyItem(item("s", { kind: "subagent_link" }))).toBe("message");
    expect(
      classifyItem(item("n", { kind: "system_notice", notice: { subtype: "interrupted" } })),
    ).toBe("message");
    expect(
      classifyItem(item("n", { kind: "system_notice", notice: { subtype: "reply_not_saved" } })),
    ).toBe("message");
    expect(
      classifyItem(item("n", { kind: "system_notice", notice: { subtype: "compact_boundary" } })),
    ).toBe("message");
    expect(classifyItem(item("n", { kind: "system_notice", notice: { subtype: "other" } }))).toBe(
      "action",
    );
    expect(classifyItem(item("x", { kind: "unrecognized" }))).toBe("action");
  });
});

describe("groupItems", () => {
  it("folds consecutive actions, even one, into a group", () => {
    const groups = groupItems([
      user("u", "go"),
      item("t", { kind: "thinking" }),
      tool("c1"),
      tool("c2"),
      item("a", { kind: "assistant_text", text: "done" }),
      tool("c3"),
    ]);
    expect(groups.map((g) => g.type)).toEqual(["item", "actions", "item", "actions"]);
    expect(groups[1]?.type === "actions" && groups[1].items.map((i) => i.itemId)).toEqual([
      "t",
      "c1",
      "c2",
    ]);
  });

  it("drops hidden items without breaking a run", () => {
    const groups = groupItems([tool("c1"), user("h", '<agent-message from="a">x'), tool("c2")]);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.type === "actions" && groups[0].items).toHaveLength(2);
  });
});

describe("setting changes (FB-72)", () => {
  const change = item("hub-setting-1:0", {
    kind: "setting_change",
    setting: { axis: "effort", from: "high", to: "low", source: "hub" },
  });

  it("is a message: it splits an actions group and is never folded", () => {
    expect(classifyItem(change)).toBe("message");
    const groups = groupItems([tool("c1"), tool("c2"), change, tool("c3")]);
    expect(groups.map((g) => g.type)).toEqual(["actions", "item", "actions"]);
    expect(groups[0]?.type === "actions" && groups[0].items.map((i) => i.itemId)).toEqual([
      "c1",
      "c2",
    ]);
    expect(groups[2]?.type === "actions" && groups[2].items.map((i) => i.itemId)).toEqual(["c3"]);
  });
});

describe("question items (FB-85)", () => {
  const ask = {
    question: "Colour?",
    header: "Colour",
    multiSelect: false,
    options: [{ label: "Red", description: "Warm" }],
  };
  const call = (id: string) =>
    item(`c-${id}`, {
      kind: "question",
      question: { toolUseId: id, state: "waiting", questions: [ask], answers: [] },
    });
  const answer = (id: string) =>
    item(`a-${id}`, {
      kind: "question",
      question: {
        toolUseId: id,
        state: "answered",
        questions: [],
        answers: [{ question: "Colour?", answer: "Red" }],
        answeredAt: "hub",
      },
    });

  it("shows the call as a message and folds its result into the same card", () => {
    const groups = groupItems([
      user("u", "hi"),
      call("t1"),
      answer("t1"),
      item("n", { text: "ok" }),
    ]);
    expect(groups.map((g) => (g.type === "item" ? g.item.itemId : g.type))).toEqual([
      "u",
      "c-t1",
      "n",
    ]);
    const index = indexQuestions([call("t1"), answer("t1")]);
    expect(index.outcomes.get("t1")).toMatchObject({ state: "answered", answeredAt: "hub" });
  });

  it("keeps a waiting card without an outcome, and a result whose call is not held", () => {
    expect(indexQuestions([call("t2")]).outcomes.size).toBe(0);
    expect(groupItems([call("t2")]).map((g) => g.type)).toEqual(["item"]);
    expect(groupItems([answer("t3")]).map((g) => g.type)).toEqual(["item"]);
  });

  it("does not show a plain tool result of a question as a raw action, and reads it as declined", () => {
    const result = item("r", {
      kind: "tool_result",
      result: { toolUseId: "t4", isError: true, summary: "refused" },
    });
    expect(groupItems([call("t4"), result]).map((g) => g.type)).toEqual(["item"]);
    expect(indexQuestions([call("t4"), result]).outcomes.get("t4")?.state).toBe("declined");
    // Another tool's result stays an action.
    expect(
      classifyItem(
        item("r2", {
          kind: "tool_result",
          result: { toolUseId: "x", isError: false, summary: "" },
        }),
        indexQuestions([call("t4")]),
      ),
    ).toBe("action");
  });

  it("marks a call with no result stale once the user writes again, or when the session is not live", () => {
    const next = item("u9", { kind: "user_text", text: "never mind", origin: "elsewhere" });
    expect([...indexQuestions([call("t5"), next]).stale]).toEqual(["t5"]);
    expect(indexQuestions([call("t5")]).stale.size).toBe(0);
    expect([...indexQuestions([call("t5")], { live: false }).stale]).toEqual(["t5"]);
    // An answered one is never stale; an agent-origin user text does not count.
    expect(indexQuestions([call("t6"), answer("t6"), next], { live: false }).stale.size).toBe(0);
    const echo = item("u8", { kind: "user_text", text: "x", origin: "agent" });
    expect(indexQuestions([call("t7"), echo]).stale.size).toBe(0);
  });

  it("the visible items leave out what the view hides (a hidden ask must not raise new messages)", () => {
    const ask = item("ask", { kind: "user_text", text: "Status", origin: "hub", statusAsk: true });
    const shown = visibleItems([user("u", "hi"), call("t8"), answer("t8"), ask]);
    expect(shown.map((i) => i.itemId)).toEqual(["u", "c-t8"]);
  });
});
