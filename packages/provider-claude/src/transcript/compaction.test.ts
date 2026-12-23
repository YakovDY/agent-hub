/**
 * FB-93: the conversation before a context compaction. The SDK's `getSessionMessages` stops at
 * a `compact_boundary` row (`parentUuid: null`); the reader hands the rows before it back through
 * the in-memory store, on demand only. These tests run the real Agent SDK against a temp
 * `CLAUDE_CONFIG_DIR`, so the SDK's own chain walk and row filtering are what is stitched.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConversationItem, ConversationPage } from "@agent-hub/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ClaudeConversation, decodeItemCursor } from "../conversation.ts";
import { TranscriptBuilder } from "./compaction-fixture.ts";
import { type ConversationSdk, createSdkConversationReader, flatItems } from "./conversation.ts";
import { GAP_NOTICE_SUBTYPE, projectFolderName, stitchOrphans, transcriptState } from "./stitch.ts";

const DIR = "/sandbox-root/compact";
let root = "";
let configDir = "";
let previousConfig: string | undefined;
let counter = 0;

beforeAll(() => {
  configDir = mkdtempSync(join(tmpdir(), "fb93-"));
  root = join(configDir, "projects");
  previousConfig = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = configDir;
});

afterAll(() => {
  if (previousConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = previousConfig;
  rmSync(configDir, { recursive: true, force: true });
});

function newId(): string {
  counter += 1;
  return `00000000-0000-4000-8000-${String(counter).padStart(12, "0")}`;
}

function write(builder: TranscriptBuilder): void {
  const folder = join(root, projectFolderName(DIR));
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `${builder.sessionId}.jsonl`), builder.text());
}

/** The real SDK with a count of the reads that went through the in-memory store. */
async function countingSdk(): Promise<{ sdk: ConversationSdk; storeReads: () => number }> {
  const real = (await import("@anthropic-ai/claude-agent-sdk")) as unknown as ConversationSdk;
  let storeReads = 0;
  const sdk: ConversationSdk = {
    getSessionMessages: (id, options) => {
      if (options.sessionStore !== undefined) storeReads += 1;
      return real.getSessionMessages(id, options);
    },
    listSubagents: (id, options) => real.listSubagents(id, options),
    getSubagentMessages: (id, agent, options) => real.getSubagentMessages(id, agent, options),
  };
  return { sdk, storeReads: () => storeReads };
}

async function setup(builder: TranscriptBuilder) {
  write(builder);
  const { sdk, storeReads } = await countingSdk();
  const reader = createSdkConversationReader(sdk, { transcriptRoot: root });
  const conversation = new ClaudeConversation({
    reader,
    session: (id) =>
      id === builder.sessionId
        ? ({ provider: "claude", projectId: "prj", cwd: DIR, live: true } as never)
        : undefined,
    project: () => ({ projectId: "prj", rootPath: DIR }),
    projects: () => [{ projectId: "prj", rootPath: DIR }],
    list: async () => [],
    folders: () => [],
  });
  return { reader, conversation, storeReads };
}

const uuids = (messages: Array<{ uuid: string }>): string[] => messages.map((m) => m.uuid);

function twoCompactions(): TranscriptBuilder {
  return new TranscriptBuilder(newId(), DIR)
    .turn("1")
    .turn("2")
    .compact("1")
    .turn("3")
    .compact("2")
    .turn("4");
}

describe("compaction (FB-93): reading", () => {
  it("reads one compaction: recent part by default, everything with scope all", async () => {
    const b = new TranscriptBuilder(newId(), DIR).turn("1").turn("2").compact("1").turn("3");
    const { reader } = await setup(b);
    const recent = await reader.read(b.sessionId, DIR);
    expect(uuids(recent)).toEqual(["b-1", "s-1", "u-3", "a-3"]);
    expect(recent[0]?.earlier).toBe(true);
    const all = await reader.read(b.sessionId, DIR, { scope: "all" });
    expect(uuids(all)).toEqual(["u-1", "a-1", "u-2", "a-2", "b-1", "s-1", "u-3", "a-3"]);
    expect(all[0]?.earlier).toBeUndefined();
    const boundary = flatItems(all).find((i) => i.itemId === "b-1:0");
    expect(boundary).toMatchObject({
      kind: "system_notice",
      notice: { subtype: "compact_boundary" },
      at: expect.any(String),
    });
  });

  it("reads several compactions in time order, each message once", async () => {
    const b = twoCompactions();
    const { reader } = await setup(b);
    const all = await reader.read(b.sessionId, DIR, { scope: "all" });
    expect(uuids(all)).toEqual([
      "u-1",
      "a-1",
      "u-2",
      "a-2",
      "b-1",
      "s-1",
      "u-3",
      "a-3",
      "b-2",
      "s-2",
      "u-4",
      "a-4",
    ]);
    expect(new Set(flatItems(all).map((i) => i.itemId)).size).toBe(flatItems(all).length);
  });

  it("does not repeat messages the SDK already returns after the boundary (preserved)", async () => {
    const b = new TranscriptBuilder(newId(), DIR).turn("1").turn("2");
    b.compact("1", { preserve: { head: "u-2", tail: "a-2" } }).turn("3");
    const { reader } = await setup(b);
    const recent = await reader.read(b.sessionId, DIR);
    expect(uuids(recent)).toContain("u-2");
    const all = await reader.read(b.sessionId, DIR, { scope: "all" });
    const ids = uuids(all);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.filter((id) => id === "u-2")).toHaveLength(1);
    expect(ids).toEqual(expect.arrayContaining(["u-1", "a-1", "u-2", "a-2", "b-1", "s-1", "u-3"]));
    expect(ids.indexOf("u-1")).toBeLessThan(ids.indexOf("b-1"));
  });

  it("keeps a gap marker and a compaction in one transcript", async () => {
    const b = new TranscriptBuilder(newId(), DIR)
      .turn("1")
      .orphan()
      .turn("2")
      .compact("1")
      .turn("3");
    b.orphan().turn("4");
    const { reader } = await setup(b);
    const all = await reader.read(b.sessionId, DIR, { scope: "all" });
    expect(uuids(all)).toEqual([
      "u-1",
      "a-1",
      "gap-u-2",
      "u-2",
      "a-2",
      "b-1",
      "s-1",
      "u-3",
      "a-3",
      "gap-u-4",
      "u-4",
      "a-4",
    ]);
    const notices = flatItems(all)
      .filter((i) => i.kind === "system_notice")
      .map((i) => i.notice?.subtype);
    expect(notices).toEqual([GAP_NOTICE_SUBTYPE, "compact_boundary", GAP_NOTICE_SUBTYPE]);
    // the recent read stitches the gap after the compaction and stops at the boundary
    const recent = await reader.read(b.sessionId, DIR);
    expect(uuids(recent)).toEqual(["b-1", "s-1", "u-3", "a-3", "gap-u-4", "u-4", "a-4"]);
  });

  it("reads the part before a compaction whose logical parent was never written (FB-113)", async () => {
    for (const logical of ["not-in-file", null]) {
      const b = new TranscriptBuilder(newId(), DIR).turn("1").compact("1", { logical }).turn("2");
      const { reader, conversation } = await setup(b);
      const all = await reader.read(b.sessionId, DIR, { scope: "all" });
      expect(uuids(all)).toEqual(["u-1", "a-1", "b-1", "s-1", "u-2", "a-2"]);
      const recent = await reader.read(b.sessionId, DIR);
      expect(uuids(recent)).toEqual(["b-1", "s-1", "u-2", "a-2"]);
      expect(recent[0]?.earlier).toBe(true);
      const page = await conversation.page(b.sessionId, { before: null, limit: 50 });
      expect(page.olderCursor).not.toBeNull();
      expect(page.historyStartsAt).toBeUndefined();
      const older = await conversation.page(b.sessionId, {
        before: page.olderCursor,
        limit: 50,
      });
      expect(older.items.map((i) => i.itemId)).toEqual(["u-1:0", "a-1:0"]);
      expect(older.olderCursor).toBeNull();
      expect(older.historyStartsAt).toBeUndefined();
      const outline = await conversation.outline(b.sessionId, "question 1");
      expect(outline.entries.map((e) => e.itemId)).toEqual(["u-1:0"]);
    }
  });

  it("reads past two such compactions in a row, and a good one, without repeats (FB-113)", async () => {
    const b = new TranscriptBuilder(newId(), DIR)
      .turn("1")
      .compact("1", { logical: "lost-a" })
      .turn("2")
      .compact("2", { logical: "lost-b" })
      .turn("3")
      .compact("3")
      .turn("4");
    const { reader, conversation } = await setup(b);
    const all = await reader.read(b.sessionId, DIR, { scope: "all" });
    const expected = [
      "u-1",
      "a-1",
      "b-1",
      "s-1",
      "u-2",
      "a-2",
      "b-2",
      "s-2",
      "u-3",
      "a-3",
      "b-3",
      "s-3",
      "u-4",
      "a-4",
    ];
    expect(uuids(all)).toEqual(expected);
    const seen: string[] = [];
    let before: string | null = null;
    do {
      const page: ConversationPage = await conversation.page(b.sessionId, { before, limit: 3 });
      seen.unshift(...page.items.map((i) => i.itemId.split(":")[0] as string));
      expect(page.historyStartsAt).toBeUndefined();
      before = page.olderCursor;
    } while (before !== null);
    expect(seen).toEqual(expected);
  });

  it("says where the history starts when nothing before a compaction can be read (FB-113)", async () => {
    // The file opens with the boundary: what was compacted is not there.
    const b = new TranscriptBuilder(newId(), DIR)
      .compact("1", { logical: "not-in-file" })
      .turn("2");
    const { conversation } = await setup(b);
    const page = await conversation.page(b.sessionId, { before: null, limit: 50 });
    expect(page.olderCursor).toBeNull();
    expect(page.historyStartsAt).toBe(page.items[0]?.at);
    const newest = await conversation.page(b.sessionId, { before: null, limit: 1 });
    expect(newest.historyStartsAt).toBeUndefined();
  });

  it("says where the history starts when an earlier part cannot be read (FB-113)", async () => {
    const report: { lost?: boolean } = {};
    const b = new TranscriptBuilder(newId(), DIR).turn("1").compact("1").turn("2");
    const first = await stitchOrphans(
      [{ uuid: "b-1", type: "system" }],
      b.text(),
      async () => {
        throw new Error("read failed");
      },
      "all",
      report,
    );
    expect(first).toHaveLength(1);
    expect(report.lost).toBe(true);
  });

  it("tells a missing transcript from an empty or unreadable one (FB-113)", async () => {
    const id = newId();
    const folder = join(root, projectFolderName(DIR));
    mkdirSync(folder, { recursive: true });
    const file = join(folder, `${id}.jsonl`);
    expect(await transcriptState(root, id, DIR)).toBe("missing");
    expect(await transcriptState(join(configDir, "nowhere"), id, DIR)).toBe("missing");
    writeFileSync(file, "");
    expect(await transcriptState(root, id, DIR)).toBe("empty");
    writeFileSync(file, new TranscriptBuilder(id, DIR).turn("1").text());
    // Messages are there: an empty answer of the SDK was a failed read.
    expect(await transcriptState(root, id, DIR)).toBe("unreadable");
    rmSync(file);
    mkdirSync(file);
    expect(await transcriptState(root, id, DIR)).toBe("unreadable");
    rmSync(file, { recursive: true });
  });

  it("is today's answer when the transcript file cannot be read", async () => {
    const b = twoCompactions();
    write(b);
    const reader = createSdkConversationReader(undefined, {
      transcriptRoot: join(configDir, "nowhere"),
    });
    const all = await reader.read(b.sessionId, DIR, { scope: "all" });
    expect(uuids(all)).toEqual(["b-2", "s-2", "u-4", "a-4"]);
  });
});

describe("compaction (FB-93): conversation pages", () => {
  async function walkBack(
    conversation: ClaudeConversation,
    sessionId: string,
    limit: number,
  ): Promise<ConversationItem[][]> {
    const pages: ConversationItem[][] = [];
    let before: string | null = null;
    for (let n = 0; n < 50; n += 1) {
      const page = await conversation.page(sessionId, { before, limit });
      pages.unshift(page.items);
      if (page.olderCursor === null) break;
      before = page.olderCursor;
    }
    return pages;
  }

  it("pages back to the first message, every item once, across both compactions", async () => {
    const b = twoCompactions();
    const { conversation, reader } = await setup(b);
    const expected = flatItems(await reader.read(b.sessionId, DIR, { scope: "all" })).map(
      (i) => i.itemId,
    );
    for (const limit of [1, 2, 3, 5]) {
      const pages = await walkBack(conversation, b.sessionId, limit);
      expect(pages.flat().map((i) => i.itemId)).toEqual(expected);
    }
  });

  it("offers an older cursor at the start of the recent part, and none at the start", async () => {
    const b = new TranscriptBuilder(newId(), DIR).turn("1").compact("1").turn("2");
    const { conversation } = await setup(b);
    const newest = await conversation.page(b.sessionId, { before: null, limit: 50 });
    expect(newest.items[0]?.itemId).toBe("b-1:0");
    expect(newest.olderCursor).not.toBeNull();
    expect(decodeItemCursor(newest.olderCursor ?? "")).toBe("b-1:0");
    const older = await conversation.page(b.sessionId, { before: newest.olderCursor, limit: 50 });
    expect(older.items.map((i) => i.itemId)).toEqual(["u-1:0", "a-1:0"]);
    expect(older.olderCursor).toBeNull();
    expect(older.headItemId).toBeNull();
  });

  it("covers the whole session in the outline and in search", async () => {
    const b = new TranscriptBuilder(newId(), DIR)
      .user("u-1", "alpha needle first")
      .assistant("a-1", "reply one")
      .compact("1")
      .user("u-2", "beta second")
      .assistant("a-2", "reply two");
    const { conversation } = await setup(b);
    const outline = await conversation.outline(b.sessionId, null);
    expect(outline.entries.filter((e) => e.kind === "user_text").map((e) => e.itemId)).toEqual([
      "u-1:0",
      "u-2:0",
    ]);
    const found = await conversation.outline(b.sessionId, "needle");
    expect(found.entries.map((e) => e.itemId)).toEqual(["u-1:0"]);
    expect(outline.entries.some((e) => e.text.startsWith("This session is being continued"))).toBe(
      false,
    );
  });

  it("leaves the part before the last compaction alone on the first page and on after", async () => {
    const b = twoCompactions();
    const { conversation, storeReads } = await setup(b);
    const first = await conversation.page(b.sessionId, { before: null, limit: 50 });
    expect(first.items.map((i) => i.itemId)).toEqual(["b-2:0", "s-2:0", "u-4:0", "a-4:0"]);
    const live = await conversation.page(b.sessionId, {
      before: null,
      limit: 50,
      after: first.headItemId ?? "",
    });
    expect(live.items).toEqual([]);
    expect(storeReads()).toBe(0);
    // a new message arrives: the tail read still does not touch the earlier part
    b.user("u-5", "late question");
    write(b);
    const tail = await conversation.page(b.sessionId, {
      before: null,
      limit: 50,
      after: first.headItemId ?? "",
    });
    expect(tail.items.map((i) => i.itemId)).toEqual(["u-5:0"]);
    expect(storeReads()).toBe(0);
    // only an older page reads it
    await conversation.page(b.sessionId, { before: first.olderCursor, limit: 50 });
    expect(storeReads()).toBeGreaterThan(0);
  });

  it("keeps cursors and ids valid when a compaction happens under an open page", async () => {
    const b = new TranscriptBuilder(newId(), DIR).turn("1").turn("2").turn("3");
    const { conversation } = await setup(b);
    const open = await conversation.page(b.sessionId, { before: null, limit: 4 });
    const held = open.items.map((i) => i.itemId);
    expect(held).toEqual(["u-2:0", "a-2:0", "u-3:0", "a-3:0"]);
    expect(open.olderCursor).not.toBeNull();
    // the session is compacted and goes on
    b.compact("1").turn("4");
    write(b);
    // the live catch-up from the held head finds its anchor in the earlier part
    const tail = await conversation.page(b.sessionId, {
      before: null,
      limit: 50,
      after: open.headItemId ?? "",
    });
    expect(tail.reset).toBeUndefined();
    expect(tail.items.map((i) => i.itemId)).toEqual(["b-1:0", "s-1:0", "u-4:0", "a-4:0"]);
    // the older cursor held from before is still good
    const older = await conversation.page(b.sessionId, { before: open.olderCursor, limit: 50 });
    expect(older.items.map((i) => i.itemId)).toEqual(["u-1:0", "a-1:0"]);
    // and the ids of the earlier items are the same ones
    const walked = (await walkBack(conversation, b.sessionId, 50)).flat().map((i) => i.itemId);
    expect(walked.slice(0, 6)).toEqual(["u-1:0", "a-1:0", ...held]);
  });
});
