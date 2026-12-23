/** FB-113: who wrote a `user_text`. Invented rows only. */
import { GUARD_MESSAGE_PREFIX, LEGACY_STATUS_PROMPT_UK, STATUS_PROMPT } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import { flatItems, mapMessages } from "./conversation.ts";

type Raw = Record<string, unknown>;

let n = 0;
function row(content: unknown, extra: Raw = {}): Raw {
  n += 1;
  return {
    type: "user",
    uuid: `u${n}`,
    session_id: "s",
    parent_tool_use_id: null,
    message: { role: "user", content },
    ...extra,
  };
}

const authors = (rows: Raw[], options = {}) =>
  flatItems(mapMessages(rows, options)).map((item) => item.author);

describe("user_text author", () => {
  it("is a person for typed text and typed commands, in the hub or a terminal", () => {
    const rows = [
      row("fix the parser"),
      row("fix the parser", { origin: { kind: "human" } }),
      row("<command-name>/review</command-name>\n<command-args>x</command-args>"),
      row("<command-message>review</command-message>"),
      row("<bash-input>ls</bash-input>"),
      row([{ type: "image", source: {} }]),
    ];
    expect(authors(rows)).toEqual(Array(6).fill("person"));
    const hubOrigin = { uuids: new Set([rows[0]?.uuid as string]), hashes: new Set<string>() };
    const [sent] = flatItems(mapMessages(rows.slice(0, 1), { hubOrigin }));
    expect(sent).toMatchObject({ origin: "hub", author: "person" });
  });

  it("is the system for injected text, the compaction summary, the guard and status asks", () => {
    const rows = [
      row("<task-notification><status>completed</status></task-notification>"),
      row("plain words", { origin: { kind: "task-notification" } }),
      row("<system-reminder>be brief</system-reminder>"),
      row("<local-command-stdout>ok</local-command-stdout>"),
      row("<bash-stdout>a</bash-stdout>"),
      row("This session is being continued from a previous conversation. Summary"),
      row("a summary in other words", { isCompactSummary: true, is_meta: true }),
      row(`${GUARD_MESSAGE_PREFIX} This is an automatic wake-up.`),
    ];
    expect(authors(rows)).toEqual(Array(rows.length).fill("system"));
    const asks = [row(STATUS_PROMPT), row(LEGACY_STATUS_PROMPT_UK)];
    const hubOrigin = {
      uuids: new Set(asks.map((r) => r.uuid as string)),
      hashes: new Set<string>(),
    };
    expect(authors(asks, { hubOrigin })).toEqual(["system", "system"]);
  });

  it("is an agent for peer and agent messages and a subagent's prompt", () => {
    const rows = [
      row("report", { origin: { kind: "peer", from: "s1" } }),
      row([{ type: "image", source: {} }], { origin: { kind: "peer", from: "s1" } }),
      row('<agent-message from="a">done</agent-message>'),
      row('Another Claude session sent a message:\n<agent-message from="a">done</agent-message>'),
      row("from elsewhere", {
        origin: { kind: "task-notification", subkind: "peer-send-message" },
      }),
      row("look into it", { parent_tool_use_id: "toolu_1" }),
    ];
    expect(authors(rows)).toEqual(Array(rows.length).fill("agent"));
    expect(authors([row("look into it")], { agentId: "a1" })).toEqual(["agent"]);
  });

  it("is null, never a person, when the record is marked otherwise and no rule fits", () => {
    const rows = [
      row("a line", { origin: { kind: "channel", server: "x" } }),
      row("a line", { origin: { kind: "coordinator" } }),
      row("a line", { is_meta: true }),
      row([{ type: "document", source: {} }], { is_meta: true }),
      row("<command-name>/x</command-name>", { origin: { kind: "channel", server: "x" } }),
    ];
    expect(authors(rows)).toEqual(Array(rows.length).fill(null));
  });

  it("leaves an interruption a notice, the tool-use form too", () => {
    const items = flatItems(
      mapMessages([
        row("[Request interrupted by user]"),
        row([{ type: "text", text: "[Request interrupted by user for tool use]" }]),
      ]),
    );
    for (const item of items) {
      expect(item).toMatchObject({ kind: "system_notice", notice: { subtype: "interrupted" } });
      expect(item.author).toBeUndefined();
    }
  });

  it("opens both of the session guard's messages with the shared prefix", async () => {
    const script = new URL("../../../../scripts/guard/lib/messages.mjs", import.meta.url).href;
    const { wakeText, wrapUpText } = await import(script);
    const cfg = { until: null, maxWeekly: 80, maxWakes: 3 };
    for (const text of [
      wakeText({ reason: "stalled", cfg, sessionId: "s", guardPath: "guard.mjs" }),
      wrapUpText({ reason: "done" }),
    ]) {
      expect(text.startsWith(GUARD_MESSAGE_PREFIX)).toBe(true);
    }
  });
});
