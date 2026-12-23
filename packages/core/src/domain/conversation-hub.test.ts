/**
 * The conversation hub (E02 story 1, criteria 4, 5, 8 and 9 at unit level): subscribe and
 * catch-up, live updates once each and in order, reset on rewrite or unknown `after`, the
 * frame and catch-up bounds, the read triggers and their bounds over 10 simulated minutes,
 * the OQ-E02-3 fallback, at most 4 sessions read at once, and the cursor dropped 60 s after
 * the last subscriber. Fake SDK and fake timers; no `~/.claude`.
 */

import {
  ConversationFrame,
  type ConversationItem,
  type SubscriptionFrame,
} from "@agent-hub/contract";
import { ClaudeConversation } from "@agent-hub/provider-claude/conversation";
import { createSdkConversationReader } from "@agent-hub/provider-claude/transcript/index";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  assistantMessage,
  FakeConversationSdk,
  userMessage,
} from "../../test/support/transcript.ts";
import { type LocatedSession, SessionNotFound, TranscriptMissing } from "./conversation.ts";
import {
  ConversationHub,
  type ConversationHubOptions,
  type ConversationSubscriber,
  chunkItems,
} from "./conversation-hub.ts";

const DIR = "/sandbox/proj-a";

type Frame = ConversationFrame | SubscriptionFrame;

class Recorder implements ConversationSubscriber {
  frames: Frame[] = [];
  open = true;
  send(frame: Frame): boolean {
    if (!this.open) return false;
    this.frames.push(frame);
    return true;
  }
  conversation(): ConversationFrame[] {
    return this.frames.filter((f): f is ConversationFrame => f.op === "conversation");
  }
  /** Items of every conversation frame, in order. */
  items(): ConversationItem[] {
    return this.conversation().flatMap((f) => f.items);
  }
}

describe("conversation hub", () => {
  let sdk: FakeConversationSdk;
  let hub: ConversationHub;
  /** `conversation.watch` notes the hub sent, in order. */
  let notes: Array<[string, boolean]>;
  let readMs: number;
  let clock: number;
  /** Projects that are no longer registered. */
  let removed: Set<string>;

  function makeHub(options: Partial<ConversationHubOptions> = {}): ConversationHub {
    const reader = createSdkConversationReader(sdk);
    const conversation = new ClaudeConversation({
      reader: {
        ...reader,
        read: async (sessionId, dir, opts) => {
          const result = await reader.read(sessionId, dir, opts);
          clock += readMs;
          return result;
        },
      },
      session: (sessionId) =>
        sdk.sessions.has(sessionId)
          ? ({ provider: "claude", projectId: "prj_1", cwd: DIR, live: true } as never)
          : undefined,
      project: (projectId) => (removed.has(projectId) ? null : { projectId, rootPath: DIR }),
      projects: () => [{ projectId: "prj_1", rootPath: DIR }],
      list: async () => [],
      folders: () => [],
    });
    return new ConversationHub({
      service: {
        locate: async (sessionId: string): Promise<LocatedSession> => {
          if (!sdk.sessions.has(sessionId) || removed.has("prj_1")) throw new SessionNotFound();
          return { sessionId, projectId: "prj_1", dir: DIR, live: true };
        },
        pageAfter: async (sessionId, after, limit) =>
          conversation.page(sessionId, {
            before: null,
            limit,
            ...(after === null ? {} : { after }),
          }),
      },
      watchNote: (sessionId, on) => notes.push([sessionId, on]),
      projectRegistered: (projectId) => !removed.has(projectId),
      monotonic: () => clock,
      ...options,
    });
  }

  beforeEach(() => {
    vi.useFakeTimers();
    sdk = new FakeConversationSdk();
    notes = [];
    readMs = 2;
    clock = 0;
    removed = new Set();
    hub = makeHub();
  });
  afterEach(() => {
    hub.stop();
    vi.useRealTimers();
  });

  /** Settles promise chains and runs timers due within `ms`. */
  async function advance(ms: number): Promise<void> {
    await vi.advanceTimersByTimeAsync(ms);
  }

  function seed(sessionId: string, count: number): void {
    sdk.set(
      sessionId,
      Array.from({ length: count }, (_, i) =>
        i % 2 === 0
          ? userMessage(sessionId, `prompt ${i}`)
          : assistantMessage(sessionId, [{ type: "text", text: `reply ${i}` }]),
      ),
    );
  }

  function headOf(sessionId: string): string {
    const last = sdk.sessions.get(sessionId)?.at(-1);
    return `${String(last?.uuid)}:0`;
  }

  it("acknowledges, sends nothing for a subscribe at the head, then each new item once, in order", async () => {
    seed("s1", 4);
    const client = new Recorder();
    expect(await hub.subscribe("s1", client, headOf("s1"))).toBe("active");
    expect(client.frames[0]).toEqual({ op: "subscription", sessionId: "s1", status: "active" });
    await advance(10);
    expect(client.conversation()).toEqual([]);

    const reply = assistantMessage("s1", [
      { type: "text", text: "a" },
      { type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "ls" } },
    ]);
    sdk.append("s1", reply);
    hub.changed("s1");
    await advance(299);
    expect(client.conversation()).toEqual([]);
    await advance(1);
    expect(client.items().map((i) => i.itemId)).toEqual([`${reply.uuid}:0`, `${reply.uuid}:1`]);
    for (const frame of client.conversation()) ConversationFrame.parse(frame);

    // The same items are never sent twice, whatever triggers follow.
    hub.changed("s1");
    await advance(6000);
    expect(client.items()).toHaveLength(2);
    const result = userMessage("s1", "next");
    sdk.append("s1", result);
    hub.changed("s1");
    await advance(300);
    expect(client.items().map((i) => i.itemId)).toEqual([
      `${reply.uuid}:0`,
      `${reply.uuid}:1`,
      `${result.uuid}:0`,
    ]);
    // Live reads start at the anchor message (offset knownCount - 1).
    const offsets = sdk.reads("s1").map((call) => call.offset ?? 0);
    expect(offsets.at(-1)).toBe(4);
  });

  it("catches a resubscribe up with exactly the missed items; an unknown after gets reset", async () => {
    seed("s1", 3);
    const first = new Recorder();
    await hub.subscribe("s1", first, headOf("s1"));
    await advance(10);
    const held = first.items().at(-1)?.itemId ?? headOf("s1");
    hub.release(first);

    const missed = [
      userMessage("s1", "m1"),
      assistantMessage("s1", [{ type: "text", text: "m2" }]),
    ];
    sdk.append("s1", ...missed);
    const again = new Recorder();
    await hub.subscribe("s1", again, held);
    await advance(10);
    expect(again.items().map((i) => i.itemId)).toEqual(missed.map((m) => `${m.uuid}:0`));
    expect(again.conversation().every((f) => !f.reset)).toBe(true);

    const lost = new Recorder();
    await hub.subscribe("s1", lost, "gone-uuid:0");
    await advance(10);
    expect(lost.conversation()).toEqual([
      { op: "conversation", sessionId: "s1", items: [], headItemId: headOf("s1"), reset: true },
    ]);
    // The other subscriber got nothing from that catch-up read.
    expect(again.items()).toHaveLength(2);
  });

  it("sends reset when the anchor message was rewritten (compaction)", async () => {
    seed("s1", 4);
    const client = new Recorder();
    await hub.subscribe("s1", client, headOf("s1"));
    await advance(10);
    seed("s1", 2); // new uuids: the anchor is gone
    hub.changed("s1");
    await advance(300);
    expect(client.conversation()).toEqual([
      { op: "conversation", sessionId: "s1", items: [], headItemId: headOf("s1"), reset: true },
    ]);
    // Afterwards it streams from the new state again.
    const next = userMessage("s1", "after compaction");
    sdk.append("s1", next);
    hub.changed("s1");
    await advance(300);
    expect(client.items().map((i) => i.itemId)).toEqual([`${next.uuid}:0`]);
  });

  it("subscribes with no after: every item so far; refuses unknown sessions", async () => {
    seed("s1", 2);
    const client = new Recorder();
    await hub.subscribe("s1", client, null);
    await advance(10);
    expect(client.items()).toHaveLength(2);

    const stranger = new Recorder();
    expect(await hub.subscribe("nope", stranger, null)).toBe("refused");
    expect(stranger.frames).toEqual([
      { op: "subscription", sessionId: "nope", status: "refused", reason: "session_not_found" },
    ]);
    expect(sdk.reads("nope")).toEqual([]);
  });

  it("sends reset instead of a catch-up above 500 items or 512 KiB, and splits frames at 256 KiB", async () => {
    seed("big", 501);
    const many = new Recorder();
    await hub.subscribe("big", many, null);
    await advance(10);
    expect(many.conversation()).toHaveLength(1);
    expect(many.conversation()[0]?.reset).toBe(true);

    sdk.set("wide", [userMessage("wide", "start")]);
    const wide = new Recorder();
    await hub.subscribe("wide", wide, headOf("wide"));
    await advance(10);
    // Six 60 KiB replies: 360 KiB in two frames of at most 256 KiB of items.
    for (let i = 0; i < 6; i += 1) {
      sdk.append("wide", assistantMessage("wide", [{ type: "text", text: "x".repeat(60 * 1024) }]));
    }
    hub.changed("wide");
    await advance(300);
    const frames = wide.conversation();
    expect(frames).toHaveLength(2);
    expect(frames.every((f) => !f.reset)).toBe(true);
    for (const frame of frames) {
      expect(Buffer.byteLength(JSON.stringify(frame.items))).toBeLessThanOrEqual(256 * 1024);
    }
    expect(wide.items()).toHaveLength(6);
    // Nine of them (540 KiB) in one update: reset.
    for (let i = 0; i < 9; i += 1) {
      sdk.append("wide", assistantMessage("wide", [{ type: "text", text: "y".repeat(60 * 1024) }]));
    }
    hub.changed("wide");
    await advance(300);
    expect(wide.conversation().at(-1)?.reset).toBe(true);
  });

  it("refuses a subscription once a read finds no transcript at all (FB-113)", async () => {
    let reads = 0;
    hub = makeHub({
      service: {
        locate: async (sessionId: string) => ({
          sessionId,
          projectId: "prj_1",
          dir: DIR,
          live: false,
        }),
        pageAfter: async () => {
          reads += 1;
          throw new TranscriptMissing();
        },
      },
    });
    const client = new Recorder();
    await hub.subscribe("gone", client, null);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(client.frames.at(-1)).toEqual({
      op: "subscription",
      sessionId: "gone",
      status: "refused",
      reason: "transcript_missing",
    });
    expect(reads).toBe(1);
  });

  it("chunks items by serialized size, one item at least per frame", () => {
    const item = (n: number): ConversationItem => ({
      itemId: `i${n}`,
      kind: "assistant_text",
      at: null,
      agentId: null,
      parentToolUseId: null,
      cut: false,
      text: "z".repeat(100),
    });
    const chunks = chunkItems([item(1), item(2), item(3)], 500);
    expect(chunks.map((c) => c.length)).toEqual([2, 1]);
    expect(chunkItems([item(1)], 10)).toHaveLength(1);
  });

  it("performs at most one safety read per 5 s for an idle subscribed session over 10 minutes", async () => {
    seed("idle", 3);
    const client = new Recorder();
    await hub.subscribe("idle", client, headOf("idle"));
    await advance(10);
    const before = sdk.reads("idle").length;
    await advance(10 * 60_000);
    const reads = sdk.reads("idle").length - before;
    expect(reads).toBeLessThanOrEqual(120);
    expect(reads).toBeGreaterThanOrEqual(110);
    expect(client.conversation()).toEqual([]);
  });

  it("debounces hook bursts to one read and never overlaps reads of one session", async () => {
    seed("s1", 2);
    const client = new Recorder();
    await hub.subscribe("s1", client, headOf("s1"));
    await advance(10);
    const before = sdk.reads("s1").length;
    for (let i = 0; i < 20; i += 1) hub.changed("s1");
    await advance(300);
    expect(sdk.reads("s1").length - before).toBe(1);

    let inFlight = 0;
    let maxInFlight = 0;
    sdk.beforeRead = async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 800));
      inFlight -= 1;
    };
    for (let i = 0; i < 10; i += 1) {
      hub.changed("s1");
      await advance(150);
    }
    await advance(5000);
    expect(maxInFlight).toBe(1);
  });

  it("reads at most 4 sessions at once", async () => {
    const ids = ["a", "b", "c", "d", "e", "f"];
    for (const id of ids) seed(id, 1);
    let inFlight = 0;
    let maxInFlight = 0;
    sdk.beforeRead = async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 100));
      inFlight -= 1;
    };
    const clients = ids.map(() => new Recorder());
    await Promise.all(ids.map((id, i) => hub.subscribe(id, clients[i] as Recorder, null)));
    await advance(1000);
    expect(maxInFlight).toBe(4);
    for (const client of clients) expect(client.items()).toHaveLength(1);
  });

  it("switches a session whose read took over 200 ms to a 1000 ms debounce (OQ-E02-3)", async () => {
    seed("slow", 2);
    const client = new Recorder();
    await hub.subscribe("slow", client, headOf("slow"));
    await advance(10);
    readMs = 250;
    hub.changed("slow");
    await advance(300); // this read is the slow one
    const before = sdk.reads("slow").length;
    const next = userMessage("slow", "later");
    sdk.append("slow", next);
    hub.changed("slow");
    await advance(999);
    expect(sdk.reads("slow").length).toBe(before);
    await advance(1);
    expect(sdk.reads("slow").length).toBe(before + 1);
    expect(sdk.reads("slow").at(-1)?.offset).toBeGreaterThan(0);
    expect(client.items().map((i) => i.itemId)).toEqual([`${next.uuid}:0`]);
  });

  it("tells the provider to watch while a session has subscribers, once per change", async () => {
    seed("s1", 2);
    expect(notes).toEqual([]);
    const a = new Recorder();
    const b = new Recorder();
    await hub.subscribe("s1", a, headOf("s1"));
    await hub.subscribe("s1", b, headOf("s1"));
    await advance(10);
    expect(notes).toEqual([["s1", true]]);
    expect(hub.isWatching("s1")).toBe(true);
    hub.unsubscribe("s1", a);
    expect(notes).toEqual([["s1", true]]);
    hub.release(b);
    expect(notes).toEqual([
      ["s1", true],
      ["s1", false],
    ]);
    expect(hub.isWatching("s1")).toBe(false);
    // A return within the drop window watches again.
    await hub.subscribe("s1", new Recorder(), headOf("s1"));
    expect(notes.at(-1)).toEqual(["s1", true]);
  });

  it("sends the watch note again for a provider that came back", async () => {
    seed("s1", 2);
    await hub.subscribe("s1", new Recorder(), headOf("s1"));
    await advance(10);
    hub.rewatch((id) => id === "s1");
    hub.rewatch(() => false);
    expect(notes).toEqual([
      ["s1", true],
      ["s1", true],
    ]);
  });

  it("a conversation.changed nudge reads once; a subagent nudge reads nothing", async () => {
    seed("s1", 2);
    const client = new Recorder();
    await hub.subscribe("s1", client, headOf("s1"));
    await advance(10);
    const before = sdk.reads("s1").length;
    const next = userMessage("s1", "from the file");
    sdk.append("s1", next);
    hub.changed("s1", { agentId: "agent-1" });
    await advance(300);
    expect(sdk.reads("s1").length).toBe(before);
    hub.changed("s1", { reset: false });
    await advance(300);
    expect(client.items().map((i) => i.itemId)).toEqual([`${next.uuid}:0`]);
  });

  it("ends subscriptions and reads nothing more once the session's project is unregistered", async () => {
    seed("s1", 2);
    const client = new Recorder();
    await hub.subscribe("s1", client, headOf("s1"));
    await advance(10);
    const reads = sdk.reads("s1").length;
    removed.add("prj_1");
    sdk.append("s1", userMessage("s1", "after removal"));
    hub.changed("s1");
    await advance(10_000);
    expect(sdk.reads("s1").length).toBe(reads);
    expect(client.frames.at(-1)).toEqual({ op: "subscription", sessionId: "s1", status: "ended" });
    expect(client.items()).toEqual([]);
    expect(hub.cursorSessions()).toEqual([]);
    expect(hub.subscribedSessions()).toEqual([]);
  });

  it("locates again on a subscribe within the drop window", async () => {
    seed("s1", 2);
    const a = new Recorder();
    await hub.subscribe("s1", a, headOf("s1"));
    await advance(10);
    hub.release(a);
    removed.add("prj_1");
    const b = new Recorder();
    expect(await hub.subscribe("s1", b, headOf("s1"))).toBe("refused");
    expect(b.frames).toEqual([
      { op: "subscription", sessionId: "s1", status: "refused", reason: "session_not_found" },
    ]);
  });

  it("drops the cursor and the watcher 60 s after the last subscriber leaves", async () => {
    seed("s1", 2);
    const a = new Recorder();
    const b = new Recorder();
    await hub.subscribe("s1", a, headOf("s1"));
    await hub.subscribe("s1", b, headOf("s1"));
    await advance(10);
    expect(hub.cursorSessions()).toEqual(["s1"]);
    hub.unsubscribe("s1", a);
    expect(a.frames.at(-1)).toEqual({ op: "subscription", sessionId: "s1", status: "ended" });
    hub.release(b);
    const reads = sdk.reads("s1").length;
    await advance(59_000);
    expect(hub.cursorSessions()).toEqual(["s1"]);
    expect(sdk.reads("s1").length).toBe(reads); // no safety reads without subscribers
    await advance(1000);
    expect(hub.cursorSessions()).toEqual([]);
    expect(notes.at(-1)).toEqual(["s1", false]);
  });

  it("keeps the cursor when a subscriber returns within 60 s", async () => {
    seed("s1", 2);
    const a = new Recorder();
    await hub.subscribe("s1", a, headOf("s1"));
    await advance(10);
    hub.release(a);
    await advance(30_000);
    const b = new Recorder();
    await hub.subscribe("s1", b, headOf("s1"));
    await advance(60_000);
    expect(hub.cursorSessions()).toEqual(["s1"]);
  });

  it("does not register a subscribe whose socket closed or unsubscribed meanwhile", async () => {
    seed("s1", 1);
    const client = new Recorder();
    const pending = hub.subscribe("s1", client, null);
    hub.release(client);
    expect(await pending).toBe("superseded");
    expect(hub.subscribedSessions()).toEqual([]);
    expect(client.frames).toEqual([]);
  });

  it("drops a subscriber whose socket stopped accepting frames", async () => {
    seed("s1", 1);
    const client = new Recorder();
    await hub.subscribe("s1", client, headOf("s1"));
    await advance(10);
    client.open = false;
    sdk.append("s1", userMessage("s1", "x"));
    hub.changed("s1");
    await advance(300);
    expect(hub.subscribedSessions()).toEqual([]);
  });

  it("keeps going after a failed read", async () => {
    seed("s1", 1);
    const client = new Recorder();
    await hub.subscribe("s1", client, headOf("s1"));
    await advance(10);
    sdk.failWith = new Error("disk");
    hub.changed("s1");
    await advance(300);
    sdk.failWith = null;
    const next = userMessage("s1", "later");
    sdk.append("s1", next);
    hub.changed("s1");
    await advance(300);
    expect(client.items().map((i) => i.itemId)).toEqual([`${next.uuid}:0`]);
  });
});
