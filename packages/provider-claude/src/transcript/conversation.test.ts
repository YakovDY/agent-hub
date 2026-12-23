/**
 * Conversation mapping (E02 story 1, criteria 1 and 3, every item kind) against the recorded
 * `claude-2.1.333/conversation` fixture, plus mutated and enlarged copies of its messages for
 * `system_notice`, `unrecognized` and the limits. The SDK is a fake: no `~/.claude`.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  CONVERSATION_LIMITS,
  ConversationItem,
  type ConversationItemKind,
  LEGACY_STATUS_PROMPT_UK,
  STATUS_LANGUAGE_CLAUSE,
  STATUS_PROMPT,
} from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import {
  FakeConversationSdk,
  loadConversationFixture,
} from "../../../core/test/support/transcript.ts";
import {
  createSdkConversationReader,
  cutUtf8,
  flatItems,
  type HubOrigin,
  mapMessages,
  toItemTime,
  UnrecognizedCensus,
} from "./conversation.ts";

type Raw = Record<string, unknown>;

const fixture = loadConversationFixture();
const DIR = fixture.dir;
const SESSION = fixture.sessionId;

function copy<T>(value: T): T {
  return structuredClone(value);
}

/** The fixture's messages, deep-copied. */
function messages(): Raw[] {
  return copy(fixture.messages);
}

function byType(type: string, blockType?: string): Raw {
  const found = fixture.messages.find((m) => {
    if (m.type !== type) return false;
    if (blockType === undefined) return true;
    const content = (m.message as { content?: unknown }).content;
    return Array.isArray(content) && content.some((b) => (b as Raw).type === blockType);
  });
  if (!found) throw new Error(`fixture has no ${type}/${blockType ?? "*"} message`);
  return copy(found);
}

function contentOf(message: Raw): Raw[] {
  return (message.message as { content: Raw[] }).content;
}

function items(raw: readonly unknown[], agentId?: string) {
  return flatItems(mapMessages(raw, agentId === undefined ? {} : { agentId }));
}

describe("conversation fixture (claude-2.1.333)", () => {
  it("holds only $SANDBOX/$HOME paths, one session and one subagent trace", () => {
    const text = JSON.stringify(loadConversationFixture("$SANDBOX", "$HOME"));
    expect(text).not.toMatch(/\/Users\/|\/private\/|\/var\/folders/);
    expect(fixture.claudeVersion).toBe("2.1.333");
    expect(fixture.subagents).toHaveLength(1);
  });

  it("maps one item per content block, in transcript order, with the kinds of the item table", () => {
    const mapped = mapMessages(fixture.messages);
    const all = flatItems(mapped);
    // One message per block in this recording; itemIds are `<uuid>:<blockIndex>`.
    const expectedIds = fixture.messages.flatMap((m) => {
      const content = (m.message as { content?: unknown }).content;
      const count = Array.isArray(content) ? content.length : 1;
      return Array.from({ length: count }, (_, i) => `${m.uuid}:${i}`);
    });
    expect(all.map((i) => i.itemId)).toEqual(expectedIds);
    expect(all.map((i) => i.kind)).toEqual([
      "user_text",
      "thinking",
      "assistant_text",
      "tool_call",
      "tool_result",
      "subagent_link",
      "tool_result",
      "assistant_text",
    ] satisfies ConversationItemKind[]);
    for (const item of all) expect(ConversationItem.parse(item)).toEqual(item);
    expect(all.every((i) => i.agentId === null && i.cut === false)).toBe(true);
    // `at` is each message's timestamp.
    expect(all.map((i) => i.at)).toEqual(
      fixture.messages.map((m) => new Date(String(m.timestamp)).toISOString()),
    );
  });

  it("carries the fields of each kind; thinking is a marker only", () => {
    const all = items(fixture.messages);
    const [user, thinking, , bash, bashResult, link, linkResult, reply] = all;
    expect(user).toMatchObject({ kind: "user_text", origin: "elsewhere" });
    expect(user?.text).toContain("echo conversation-fixture");
    expect(thinking).toMatchObject({ kind: "thinking", thinking: { redacted: false } });
    expect(thinking?.text).toBeUndefined();
    const signature = String(contentOf(byType("assistant", "thinking"))[0]?.signature);
    expect(JSON.stringify(all)).not.toContain(signature);
    expect(bash).toMatchObject({
      kind: "tool_call",
      tool: { name: "Bash", filePaths: [] },
    });
    expect(JSON.parse(bash?.tool?.inputPreview ?? "")).toMatchObject({
      command: "echo conversation-fixture",
    });
    expect(bashResult).toMatchObject({
      kind: "tool_result",
      result: { toolUseId: bash?.tool?.toolUseId, isError: false, summary: "conversation-fixture" },
    });
    const agentId = fixture.subagents[0]?.agentId;
    expect(link).toMatchObject({
      kind: "subagent_link",
      subagent: {
        agentId,
        agentType: "general-purpose",
        description: "Say pong",
        status: "done",
      },
    });
    expect(linkResult?.result?.toolUseId).toBe(link?.subagent?.toolUseId);
    expect(reply?.kind).toBe("assistant_text");
    expect(reply?.text).toContain("conversation-fixture");
  });

  it("maps the subagent trace in the same model, with its agentId and agent origin", () => {
    const trace = fixture.subagents[0];
    if (!trace) throw new Error("no trace");
    const all = items(trace.messages, trace.agentId);
    expect(all.map((i) => i.kind)).toEqual(["user_text", "assistant_text"]);
    for (const item of all) {
      expect(ConversationItem.parse(item)).toEqual(item);
      expect(item.agentId).toBe(trace.agentId);
    }
    expect(all[0]).toMatchObject({ origin: "agent" });
    expect(all[0]?.parentToolUseId).toMatch(/^toolu_/);
  });

  it("gives equal itemIds across two reads of the same transcript", () => {
    expect(items(messages())).toEqual(items(messages()));
  });
});

describe("mutated copies: notices, statuses, unrecognized shapes", () => {
  it("maps system rows and interrupted user text to system_notice", () => {
    const base = byType("user");
    const system = {
      ...copy(base),
      type: "system",
      subtype: "compact_boundary",
      message: undefined,
    };
    const withText = { ...copy(base), type: "system", subtype: undefined, content: "Note" };
    const interrupted = copy(base);
    (interrupted.message as Raw).content = "[Request interrupted by user for tool use]";
    const all = items([system, withText, interrupted]);
    expect(all.map((i) => [i.kind, i.notice?.subtype, i.text])).toEqual([
      ["system_notice", "compact_boundary", undefined],
      ["system_notice", "system", "Note"],
      ["system_notice", "interrupted", "[Request interrupted by user for tool use]"],
    ]);
    for (const item of all) ConversationItem.parse(item);
  });

  it("marks tool-generated user text as agent, and maps media blocks as markers", () => {
    const base = byType("user");
    const tool = { ...copy(base), parent_tool_use_id: "toolu_x" };
    const media = copy(base);
    (media.message as Raw).content = [
      { type: "text", text: "see" },
      { type: "image", source: {} },
      { type: "document", source: {} },
    ];
    const all = items([tool, media]);
    expect(all.map((i) => [i.kind, i.origin, i.text])).toEqual([
      ["user_text", "agent", (base.message as Raw).content],
      ["user_text", "elsewhere", "see"],
      ["user_text", "elsewhere", "[image]"],
      ["user_text", "elsewhere", "[document]"],
    ]);
  });

  it("derives a subagent link's status from its result in the same read", () => {
    const blocksOf = (m: Raw): Raw[] => {
      const content = (m.message as Raw | undefined)?.content;
      return Array.isArray(content) ? (content as Raw[]) : [];
    };
    const agentUse = fixture.messages.find((m) =>
      blocksOf(m).some((b) => b.type === "tool_use" && b.name === "Agent"),
    );
    const agentId = agentUse ? blocksOf(agentUse)[0]?.id : undefined;
    const agentResult = fixture.messages.find((m) =>
      blocksOf(m).some((b) => b.type === "tool_result" && b.tool_use_id === agentId),
    );
    if (!agentUse || !agentResult) throw new Error("fixture has no Agent call and result");
    // No result yet: running, agent unknown.
    expect(items([copy(agentUse)])[0]?.subagent).toMatchObject({
      status: "running",
      agentId: null,
    });
    // An error result: failed.
    const failed = copy(agentResult);
    (contentOf(failed)[0] as Raw).is_error = true;
    expect(items([copy(agentUse), failed])[0]?.subagent?.status).toBe("failed");
    // A Task tool_use is a subagent link too.
    const task = copy(agentUse);
    (contentOf(task)[0] as Raw).name = "Task";
    expect(items([task])[0]?.kind).toBe("subagent_link");
  });

  it("maps unknown message types and block types to unrecognized, never throwing", () => {
    const user = byType("user");
    const assistant = byType("assistant", "text");
    const attachment = { ...copy(user), type: "attachment", subtype: "file" };
    const noBody = { ...copy(user), message: "not an object" };
    const oddAssistant = copy(assistant);
    (oddAssistant.message as Raw).content = [{ type: "server_tool_use" }, 42];
    const oddUser = copy(user);
    (oddUser.message as Raw).content = [{ type: "mystery" }];
    const numberContent = copy(user);
    (numberContent.message as Raw).content = 7;
    const all = items([attachment, noBody, oddAssistant, oddUser, numberContent, null, "x"]);
    expect(all.map((i) => [i.kind, i.raw])).toEqual([
      ["unrecognized", { type: "attachment", subtype: "file" }],
      ["unrecognized", { type: "user", subtype: null }],
      ["unrecognized", { type: "assistant", subtype: "server_tool_use" }],
      ["unrecognized", { type: "assistant", subtype: null }],
      ["unrecognized", { type: "user", subtype: "mystery" }],
      ["unrecognized", { type: "user", subtype: null }],
      ["unrecognized", { type: "unknown", subtype: null }],
      ["unrecognized", { type: "unknown", subtype: null }],
    ]);
    for (const item of all) ConversationItem.parse(item);
    // Messages without a uuid get positional ids.
    expect(all.at(-1)?.itemId).toBe("noid-6:0");
  });

  it("shows thinking only as a marker with its length; redacted thinking as redacted", () => {
    const message = byType("assistant", "thinking");
    message.thinkingDisplay = "summarized"; // FB-63: only `updates` notes are shown as text
    contentOf(message)[0] = { type: "thinking", thinking: "SECRET-THOUGHT", signature: "s" };
    contentOf(message)[1] = { type: "redacted_thinking", data: "opaque" };
    const all = items([message]);
    expect(all.map((i) => i.thinking)).toEqual([
      { redacted: false, chars: 14 },
      { redacted: true, chars: 0 },
    ]);
    expect(JSON.stringify(all)).not.toContain("SECRET-THOUGHT");
    expect(JSON.stringify(all)).not.toContain("opaque");
  });

  it("collects file paths named by a tool input", () => {
    const message = byType("assistant", "tool_use");
    contentOf(message)[0] = {
      type: "tool_use",
      id: "toolu_e",
      name: "Edit",
      input: { file_path: "/s/a.md", path: "/s/b", notebook_path: "/s/c.ipynb", other: "/s/d" },
    };
    expect(items([message])[0]?.tool?.filePaths).toEqual(["/s/a.md", "/s/b", "/s/c.ipynb"]);
  });
});

describe("limits (criterion 3)", () => {
  it("cuts 100 KiB text at 64 KiB, a 10 KiB input preview and result summary at 2 KiB", () => {
    const reply = byType("assistant", "text");
    contentOf(reply)[0] = { type: "text", text: "a".repeat(100 * 1024) };
    const call = byType("assistant", "tool_use");
    const callBlock = contentOf(call)[0] as Raw;
    callBlock.input = { command: `echo ${"b".repeat(10 * 1024)}` };
    const result = byType("user", "tool_result");
    const resultBlock = contentOf(result)[0] as Raw;
    resultBlock.tool_use_id = callBlock.id;
    resultBlock.content = [{ type: "text", text: "c".repeat(10 * 1024) }];
    const [text, preview, summary] = items([reply, call, result]);
    expect(text?.text).toHaveLength(CONVERSATION_LIMITS.textBytes);
    expect(preview?.tool?.inputPreview).toHaveLength(CONVERSATION_LIMITS.previewBytes);
    expect(summary?.result?.summary).toHaveLength(CONVERSATION_LIMITS.summaryBytes);
    expect([text?.cut, preview?.cut, summary?.cut]).toEqual([true, true, true]);
    for (const item of [text, preview, summary]) ConversationItem.parse(item);
  });

  it("cuts at a character boundary and leaves short text alone", () => {
    const cut = cutUtf8("é".repeat(40_000), CONVERSATION_LIMITS.textBytes);
    expect(cut.cut).toBe(true);
    expect(Buffer.byteLength(cut.text, "utf8")).toBeLessThanOrEqual(CONVERSATION_LIMITS.textBytes);
    expect(cut.text).not.toContain("�");
    expect(cutUtf8("😀😀", 5)).toEqual({ text: "😀", cut: true });
    expect(cutUtf8("short", 10)).toEqual({ text: "short", cut: false });
  });

  it("normalises timestamps to the contract's Time, else null", () => {
    expect(toItemTime("2026-12-01T20:22:33Z")).toBe("2026-12-01T20:22:33.000Z");
    expect(toItemTime(0)).toBe("1970-01-01T00:00:00.000Z");
    expect(toItemTime("nope")).toBeNull();
    expect(toItemTime(undefined)).toBeNull();
  });
});

describe("hub origin and the unrecognized census (AD-46)", () => {
  const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
  const typed = (uuid: string, text: string, extra: Raw = {}): Raw => ({
    type: "user",
    uuid,
    session_id: SESSION,
    message: { role: "user", content: text },
    parent_tool_use_id: null,
    ...extra,
  });
  const origins = (list: Raw[], hubOrigin?: HubOrigin) =>
    flatItems(mapMessages(list, hubOrigin ? { hubOrigin } : {}))
      .filter((item) => item.kind === "user_text")
      .map((item) => item.origin);

  it("marks a top-level user text hub by uuid or by the hash of its full text", () => {
    const long = "x".repeat(CONVERSATION_LIMITS.textBytes + 10);
    const list = [
      typed("u1", "by uuid"),
      typed("u2", "by hash"),
      typed("u3", long),
      typed("u4", "typed elsewhere"),
      typed("u5", "by hash", { parent_tool_use_id: "toolu_1" }),
    ];
    const hubOrigin = { uuids: new Set(["u1"]), hashes: new Set([sha("by hash"), sha(long)]) };
    expect(origins(list, hubOrigin)).toEqual(["hub", "hub", "hub", "elsewhere", "agent"]);
    expect(origins(list)).toEqual(["elsewhere", "elsewhere", "elsewhere", "elsewhere", "agent"]);
    const items = flatItems(mapMessages(list, { hubOrigin }));
    expect(items[2]).toMatchObject({ origin: "hub", cut: true });
  });

  it("marks the hub's status asks (FB-87), only when the hub sent them", () => {
    const watchdog =
      "agent-hub status check: your background agent general-purpose (started 09:05) has shown no activity for 7 min. Check on it with your own tools and reply in one line; change nothing else.";
    const list = [
      typed("a1", STATUS_PROMPT),
      typed("a2", LEGACY_STATUS_PROMPT_UK),
      typed("a3", watchdog),
      typed("a4", `${watchdog} ${STATUS_LANGUAGE_CLAUSE}`),
      typed("a5", "Status check from agent-hub: typed by a person"),
      typed("a6", STATUS_PROMPT),
    ];
    const hubOrigin = {
      uuids: new Set(["a1", "a2", "a3", "a4", "a5"]),
      hashes: new Set<string>(),
    };
    const flags = flatItems(mapMessages(list, { hubOrigin })).map((item) => item.statusAsk);
    expect(flags).toEqual([true, true, true, true, undefined, undefined]);
  });

  it("marks a user text whose record says another agent sent it (FB-3 follow-up), no other kind", () => {
    const list = [
      typed("p1", "report one", { origin: { kind: "peer", from: "s1" } }),
      typed("p2", "typed by a person", { origin: { kind: "human" } }),
      typed("p3", "from a channel", { origin: { kind: "channel", server: "x" } }),
      typed("p4", "no marker"),
      typed("p5", "task note", { origin: { kind: "task-notification" } }),
    ];
    const flags = flatItems(mapMessages(list)).map((item) => item.peer);
    expect(flags).toEqual([true, undefined, undefined, undefined, undefined]);
  });

  it("marks by the hub's records sent with the read, and counts unrecognized shapes", async () => {
    const sdk = new FakeConversationSdk();
    sdk.set(SESSION, [typed("u1", "hi"), { type: "mystery", subtype: "new_kind", uuid: "m1" }], []);
    const seen: Array<[string, string | null]> = [];
    const reader = createSdkConversationReader(sdk, {
      onUnrecognized: (type, subtype) => seen.push([type, subtype]),
    });
    const plain = flatItems(await reader.read(SESSION, DIR));
    expect(plain[0]).toMatchObject({ kind: "user_text", origin: "elsewhere" });
    const hub = { messages: { hashes: [], ids: ["u1"] }, answers: {}, uploads: {} };
    const marked = flatItems(await reader.read(SESSION, DIR, { hub }));
    expect(marked[0]).toMatchObject({ kind: "user_text", origin: "hub" });
    expect(seen[0]).toEqual(["mystery", "new_kind"]);
    const census = new UnrecognizedCensus();
    census.add("mystery", "new_kind");
    census.add("mystery", "new_kind");
    census.add("other", null);
    expect(census.toJSON()).toEqual([
      { type: "mystery", subtype: "new_kind", count: 2 },
      { type: "other", subtype: null, count: 1 },
    ]);
  });
});

describe("SDK-backed reader", () => {
  it("always passes dir and includeSystemMessages, and offsets reads", async () => {
    const sdk = new FakeConversationSdk();
    sdk.set(SESSION, messages(), fixture.subagents);
    const reader = createSdkConversationReader(sdk);
    const all = await reader.read(SESSION, DIR);
    expect(all).toHaveLength(fixture.messages.length);
    const tail = await reader.read(SESSION, DIR, { offset: 6 });
    expect(tail.map((m) => m.uuid)).toEqual(all.slice(6).map((m) => m.uuid));
    expect(sdk.calls).toEqual([
      { fn: "getSessionMessages", sessionId: SESSION, dir: DIR, includeSystemMessages: true },
      {
        fn: "getSessionMessages",
        sessionId: SESSION,
        dir: DIR,
        includeSystemMessages: true,
        offset: 6,
      },
    ]);
    await expect(reader.read(SESSION, "relative/dir")).rejects.toThrow(TypeError);
  });

  it("resolves a link's agentId from listSubagents only when the result does not name it", async () => {
    const sdk = new FakeConversationSdk();
    const stripped = messages().map((m) => {
      const content = (m.message as Raw | undefined)?.content;
      if (!Array.isArray(content)) return m;
      for (const block of content as Raw[]) {
        if (block.type === "tool_result" && Array.isArray(block.content)) {
          block.content = [{ type: "text", text: "pong" }];
        }
      }
      return m;
    });
    sdk.set(SESSION, stripped, fixture.subagents);
    const reader = createSdkConversationReader(sdk);
    const link = flatItems(await reader.read(SESSION, DIR)).find((i) => i.kind === "subagent_link");
    expect(link?.subagent?.agentId).toBe(fixture.subagents[0]?.agentId);
    expect(sdk.calls.map((c) => c.fn)).toEqual([
      "getSessionMessages",
      "listSubagents",
      "getSubagentMessages",
    ]);
    expect(sdk.calls.every((c) => c.dir === DIR)).toBe(true);

    // The recorded result names the agent: no subagent lookups.
    const named = new FakeConversationSdk();
    named.set(SESSION, messages(), fixture.subagents);
    await createSdkConversationReader(named).read(SESSION, DIR);
    expect(named.calls.map((c) => c.fn)).toEqual(["getSessionMessages"]);
  });

  it("lists subagents and reads one trace with its agentId", async () => {
    const sdk = new FakeConversationSdk();
    sdk.set(SESSION, messages(), fixture.subagents);
    const reader = createSdkConversationReader(sdk);
    const agentId = fixture.subagents[0]?.agentId ?? "";
    expect(await reader.listSubagents(SESSION, DIR)).toEqual([agentId]);
    const trace = flatItems(await reader.readSubagent(SESSION, agentId, DIR));
    expect(trace.every((i) => i.agentId === agentId)).toBe(true);
  });
});

describe("FB-63 progress updates stored as thinking blocks", () => {
  const updates = JSON.parse(
    readFileSync(
      new URL("../../../core/fixtures/claude-2.1.341/conversation/updates.json", import.meta.url),
      "utf8",
    ),
  ) as { messages: Raw[] };

  it("maps a non-empty thinking block to a muted assistant update with its text", () => {
    const items = flatItems(mapMessages(updates.messages));
    expect(items[0]).toMatchObject({
      kind: "assistant_text",
      update: true,
      text: "Reading the **config** first.",
    });
    expect(items[1]?.kind).toBe("tool_call");
    expect(ConversationItem.safeParse(items[0]).success).toBe(true);
  });

  it("keeps an empty thinking block (even in an updates entry) a marker without text", () => {
    const items = flatItems(mapMessages(updates.messages));
    expect(items[2]).toMatchObject({ kind: "thinking", thinking: { redacted: false, chars: 0 } });
    expect(items[2]?.text).toBeUndefined();
    expect(items[3]).toMatchObject({ kind: "assistant_text", text: "Done." });
    expect(items[3]?.update).toBeUndefined();
  });

  it("keeps thinking text of another display mode a marker and never sends it", () => {
    const rows = copy(updates.messages);
    (rows[0] as Raw).thinkingDisplay = "summarized";
    const item = flatItems(mapMessages(rows))[0];
    expect(item).toMatchObject({ kind: "thinking", thinking: { chars: 29 } });
    expect(JSON.stringify(item)).not.toContain("config");
  });

  it("treats an entry marked thinkingDisplay updates as an update", () => {
    const rows = copy(updates.messages);
    (rows[0] as Raw).thinkingDisplay = "updates";
    expect(flatItems(mapMessages(rows))[0]).toMatchObject({ kind: "assistant_text", update: true });
  });
});
