/**
 * FB-49 P5: the Claude plugin's conversation reads: the newest and older pages, the `after`
 * catch-up (tail read, anchor gone, more than a page), the outline, a subagent trace and the
 * op handlers' error codes. The SDK reader is a fake over mapped messages.
 */
import type { ConversationItem } from "@agent-hub/contract";
import { ProviderError } from "@agent-hub/contract/provider/v2";
import type { ConversationReader, MappedMessage } from "@agent-hub/core/internal/domain/transcript";
import { describe, expect, it } from "vitest";
import { ClaudeConversation } from "./conversation.ts";
import { createReadOps, type ReadSide } from "./read-ops.ts";

const S = "0b5f6c2e-1111-4111-8111-111111111111";
const AT0 = Date.parse("2026-12-16T10:00:00.000Z");

function item(
  itemId: string,
  kind: ConversationItem["kind"],
  n: number,
  text?: string,
): ConversationItem {
  return {
    itemId,
    kind,
    at: new Date(AT0 + n * 1000).toISOString(),
    agentId: null,
    parentToolUseId: null,
    cut: false,
    ...(text === undefined ? {} : { text }),
  };
}

/** One message per user line, with two assistant blocks after it. */
function transcript(turns: number): MappedMessage[] {
  const out: MappedMessage[] = [];
  for (let i = 0; i < turns; i += 1) {
    out.push({
      uuid: `u${i}`,
      blocks: 1,
      items: [{ ...item(`u${i}:0`, "user_text", i * 3, `question ${i}`), origin: "user" }],
    });
    out.push({
      uuid: `a${i}`,
      blocks: 2,
      items: [
        item(`a${i}:0`, "assistant_text", i * 3 + 1, `answer ${i}`),
        item(`a${i}:1`, "assistant_text", i * 3 + 2, `more ${i}`),
      ],
    });
  }
  return out;
}

function setup(messages: () => MappedMessage[], options: { live?: boolean } = {}) {
  const reads: Array<{ offset?: number }> = [];
  const reader: ConversationReader = {
    read: async (_id, _dir, opts) => {
      reads.push(opts ?? {});
      const all = messages();
      return all.slice(opts?.offset ?? 0);
    },
    listSubagents: async () => ["agent1"],
    readSubagent: async () => [
      {
        uuid: "s0",
        blocks: 1,
        items: [{ ...item("s0:0", "assistant_text", 1, "sub"), agentId: "agent1" }],
      },
    ],
  };
  const conversation = new ClaudeConversation({
    reader,
    session: (id) =>
      id === S
        ? ({ provider: "claude", projectId: "prj", cwd: "/p", live: options.live ?? true } as never)
        : undefined,
    project: () => ({ projectId: "prj", rootPath: "/p" }),
    projects: () => [{ projectId: "prj", rootPath: "/p" }],
    list: async () => [],
    folders: () => [],
  });
  return { conversation, reads };
}

describe("ClaudeConversation", () => {
  it("pages newest first and walks back by the older cursor", async () => {
    const { conversation } = setup(() => transcript(4));
    const newest = await conversation.page(S, { before: null, limit: 5 });
    expect(newest.items.map((i) => i.itemId)).toEqual(["a2:0", "a2:1", "u3:0", "a3:0", "a3:1"]);
    expect(newest.headItemId).toBe("a3:1");
    expect(newest.live).toBe(true);
    const older = await conversation.page(S, { before: newest.olderCursor, limit: 5 });
    expect(older.headItemId).toBeNull();
    expect(older.items.map((i) => i.itemId)).toEqual(["a0:1", "u1:0", "a1:0", "a1:1", "u2:0"]);
    expect(older.reset).toBeUndefined();
  });

  it("answers the items after an anchor, oldest first, and reads only the tail the second time", async () => {
    let turns = 2;
    const { conversation, reads } = setup(() => transcript(turns));
    const first = await conversation.page(S, { before: null, limit: 50 });
    expect(first.headItemId).toBe("a1:1");
    turns = 3;
    const next = await conversation.page(S, { before: null, limit: 50, after: "a1:1" });
    expect(next.items.map((i) => i.itemId)).toEqual(["u2:0", "a2:0", "a2:1"]);
    expect(next.headItemId).toBe("a2:1");
    expect(next.reset).toBeUndefined();
    // The page remembered where it ended; this read starts at the last message.
    turns = 4;
    reads.length = 0;
    const again = await conversation.page(S, { before: null, limit: 50, after: "a2:1" });
    expect(again.items.map((i) => i.itemId)).toEqual(["u3:0", "a3:0", "a3:1"]);
    expect(reads).toEqual([{ offset: 5 }]);
    // Nothing new: an empty page that still names the head.
    const none = await conversation.page(S, { before: null, limit: 50, after: "a3:1" });
    expect(none.items).toEqual([]);
    expect(none.headItemId).toBe("a3:1");
  });

  it("answers reset (no items, the head named) when the anchor is gone or more than a page arrived", async () => {
    const { conversation } = setup(() => transcript(3));
    const gone = await conversation.page(S, { before: null, limit: 4, after: "compacted:0" });
    expect(gone.reset).toBe(true);
    expect(gone.items).toEqual([]);
    expect(gone.headItemId).toBe("a2:1");
    const flood = await conversation.page(S, { before: null, limit: 3, after: "u0:0" });
    expect(flood.reset).toBe(true);
    expect(flood.items).toEqual([]);
    expect(flood.headItemId).toBe("a2:1");
  });

  it("reads the whole transcript again when the remembered anchor moved", async () => {
    let messages = transcript(2);
    const { conversation, reads } = setup(() => messages);
    await conversation.page(S, { before: null, limit: 50 });
    // A rewrite: the last message differs from the one remembered.
    messages = [
      ...transcript(1),
      { uuid: "x", blocks: 1, items: [item("x:0", "user_text", 50, "new")] },
      { uuid: "y", blocks: 1, items: [item("y:0", "assistant_text", 51, "new")] },
    ];
    reads.length = 0;
    const page = await conversation.page(S, { before: null, limit: 50, after: "a1:1" });
    expect(page.reset).toBe(true);
    expect(reads).toEqual([{ offset: 3 }, {}]);
  });

  it("refuses a malformed cursor and an unknown subagent, and keeps a trace out of the main page", async () => {
    const { conversation } = setup(() => transcript(1));
    await expect(conversation.page(S, { before: "!!", limit: 5 })).rejects.toThrow("bad cursor");
    await expect(conversation.subagentPage(S, "nope", { before: null, limit: 5 })).rejects.toThrow(
      "subagent_not_found",
    );
    const trace = await conversation.subagentPage(S, "agent1", { before: null, limit: 5 });
    expect(trace.agentId).toBe("agent1");
    expect(trace.items.map((i) => i.itemId)).toEqual(["s0:0"]);
  });

  it("is unavailable for a missing transcript of a session that is not live", async () => {
    const { conversation } = setup(() => [], { live: false });
    await expect(conversation.page(S, { before: null, limit: 5 })).rejects.toThrow(
      "transcript_unavailable",
    );
    const live = setup(() => [], { live: true });
    expect((await live.conversation.page(S, { before: null, limit: 5 })).items).toEqual([]);
  });
});

describe("a session without messages that is not live (FB-113)", () => {
  function sessionWith(state: "missing" | "empty" | "unreadable") {
    return new ClaudeConversation({
      reader: {
        read: async () => [],
        transcript: async () => state,
        listSubagents: async () => [],
        readSubagent: async () => [],
      },
      session: () => ({ provider: "claude", projectId: "prj", cwd: "/p", live: false }) as never,
      project: () => ({ projectId: "prj", rootPath: "/p" }),
      projects: () => [],
      list: async () => [],
      folders: () => [],
    });
  }
  const request = { before: null, limit: 5 };

  it("is transcript_missing only when certainly no file exists", async () => {
    const gone = sessionWith("missing");
    await expect(gone.page(S, request)).rejects.toThrow("transcript_missing");
    await expect(gone.page(S, { ...request, after: "x:0" })).rejects.toThrow("transcript_missing");
    await expect(gone.outline(S, null)).rejects.toThrow("transcript_missing");
    const unreadable = sessionWith("unreadable");
    await expect(unreadable.page(S, request)).rejects.toThrow("transcript_unavailable");
  });

  it("is an empty page for a file that holds no conversation", async () => {
    const empty = sessionWith("empty");
    expect(await empty.page(S, request)).toMatchObject({ items: [], olderCursor: null });
    expect((await empty.outline(S, null)).entries).toEqual([]);
  });
});

describe("read ops: conversation and history", () => {
  function ops(messages: MappedMessage[]) {
    const { conversation } = setup(() => messages);
    const side: ReadSide = {
      conversation,
      transcriptReader: {
        listSessions: async () => [
          {
            sessionId: "a",
            title: "T",
            customTitle: null,
            summary: "Sum",
            lastModified: 3000,
            createdAt: 1000,
            gitBranch: "main",
            cwd: "/p/sub",
          },
          {
            sessionId: "b",
            title: null,
            customTitle: "Own",
            summary: "x",
            lastModified: 2000,
            createdAt: null,
            gitBranch: null,
            cwd: null,
          },
          {
            sessionId: "live",
            title: null,
            customTitle: null,
            summary: null,
            lastModified: 9000,
            createdAt: null,
            gitBranch: null,
            cwd: "/p",
          },
          {
            sessionId: "c",
            title: null,
            customTitle: null,
            summary: null,
            lastModified: 2000,
            createdAt: null,
            gitBranch: null,
            cwd: "/p",
          },
          // Broken metadata: left out, or the hub would refuse the whole page.
          {
            sessionId: "relative",
            title: null,
            customTitle: null,
            summary: null,
            lastModified: 9500,
            createdAt: null,
            gitBranch: null,
            cwd: "p/sub",
          },
        ],
      },
      heldTitle: (id) => (id === "c" ? "Held" : null),
      onHistory: () => {},
      commands: {
        get: async () => null,
        getByCwd: async () => ({ source: "none", fetchedAt: null, commands: [] }),
      },
      models: {
        get: async () => ({ source: "none", fetchedAt: null, models: [], defaultEffort: null }),
      },
    };
    return createReadOps(() => side);
  }

  it("maps domain failures to plugin result codes", async () => {
    const read = ops(transcript(1));
    await expect(
      read["conversation.page"]({ sessionId: "unknown-id", limit: 5 }),
    ).rejects.toMatchObject({ code: "session_not_found" });
    await expect(
      read["conversation.page"]({ sessionId: S, before: "!!", limit: 5 }),
    ).rejects.toMatchObject({ code: "bad_request" });
    await expect(
      read["conversation.page"]({ sessionId: S, agentId: "nope", limit: 5 }),
    ).rejects.toMatchObject({ code: "subagent_not_found" });
    await expect(
      read["conversation.page"]({ sessionId: S, agentId: "agent1", after: "x", limit: 5 }),
    ).rejects.toBeInstanceOf(ProviderError);
  });

  it("serves the outline of the user's messages", async () => {
    const read = ops(transcript(3));
    const outline = await read["conversation.outline"]({ sessionId: S });
    expect(outline.entries.filter((e) => e.kind === "user_text").map((e) => e.text)).toEqual([
      "question 0",
      "question 1",
      "question 2",
    ]);
    const found = await read["conversation.outline"]({ sessionId: S, q: "answer 1" });
    expect(found.entries.map((e) => e.itemId)).toEqual(["a1:0"]);
  });

  it("leaves what another agent sent out of the outline and search (FB-3 follow-up)", async () => {
    const intro = "Another Claude session sent a message:";
    const user = (n: number, text: string, extra: Partial<ConversationItem> = {}) => ({
      uuid: `x${n}`,
      blocks: 1,
      items: [{ ...item(`x${n}:0`, "user_text", n, text), origin: "elsewhere" as const, ...extra }],
    });
    const read = ops([
      user(0, "question zeta"),
      user(1, `${intro}\n<agent-message from="a1">zeta report</agent-message>`),
      user(2, '<agent-message from="a1">zeta midturn</agent-message>'),
      user(3, "zeta marked, no tag", { peer: true }),
      user(4, 'typed zeta, why is <agent-message from="a1"> shown?'),
      user(5, `zeta ${intro}\n<agent-message from="a1">typed`),
      user(6, "zeta from a person, other origin", { origin: "hub" }),
    ]);
    const all = await read["conversation.outline"]({ sessionId: S });
    expect(all.entries.map((e) => e.itemId)).toEqual(["x0:0", "x4:0", "x5:0", "x6:0"]);
    const found = await read["conversation.outline"]({ sessionId: S, q: "zeta" });
    expect(found.entries.map((e) => e.itemId).sort()).toEqual(["x0:0", "x4:0", "x5:0", "x6:0"]);
  });

  it("lists sessions newest first with a keyset cursor; the hub drops the live ones", async () => {
    const read = ops([]);
    const first = await read["history.list"]({ projectRoot: "/p", limit: 2 });
    expect(first.items.map((e) => [e.sessionId, e.title, e.cwd, e.state])).toEqual([
      ["live", null, "/p", "asleep"],
      ["a", "Sum", "/p/sub", "asleep"],
    ]);
    expect(first.items[1]).toMatchObject({
      lastActivityAt: "1970-01-01T00:00:03.000Z",
      createdAt: "1970-01-01T00:00:01.000Z",
      gitBranch: "main",
    });
    expect(first.nextCursor).not.toBeNull();
    const second = await read["history.list"]({
      projectRoot: "/p",
      limit: 2,
      cursor: first.nextCursor ?? "",
    });
    // A title only the plugin holds is a name the hub's stored title gives way to.
    expect(second.items.map((e) => [e.sessionId, e.title, e.customTitle])).toEqual([
      ["b", "Own", "Own"],
      ["c", null, "Held"],
    ]);
    expect(second.nextCursor).toBeNull();
    await expect(
      read["history.list"]({ projectRoot: "/p", limit: 2, cursor: "###" }),
    ).rejects.toMatchObject({ code: "bad_request" });
  });
});
