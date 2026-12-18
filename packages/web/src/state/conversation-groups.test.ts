import type { ConversationItem } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import { classifyItem, groupItems } from "./conversation-groups.ts";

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
    expect(classifyItem(user("u", "<command-name>/clear</command-name>"))).toBe("action");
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
