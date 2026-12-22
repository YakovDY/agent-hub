/**
 * The conversation store (E02 story 1, criterion 11's live part): newest page, subscribe
 * after its head, live items appended once, reset reloads the page, "load earlier" by cursor,
 * and a resubscribe with the last itemId on every socket `ready`.
 */
import type {
  ClientFrame,
  ConversationItem,
  ConversationPage,
  ConversationStreamFrame,
  ReadyFrame,
  ResyncFrame,
} from "@agent-hub/contract";
import { describe, expect, it, vi } from "vitest";
import { appendNew, type ConversationSocket, ConversationStore } from "../src/conversation.ts";

const SESSION = "s-1";

function item(n: number): ConversationItem {
  return {
    itemId: `m${n}:0`,
    kind: "assistant_text",
    at: null,
    agentId: null,
    parentToolUseId: null,
    cut: false,
    text: `item ${n}`,
  };
}

function range(from: number, to: number): ConversationItem[] {
  return Array.from({ length: to - from + 1 }, (_, i) => item(from + i));
}

function page(items: ConversationItem[], extra: Partial<ConversationPage> = {}): ConversationPage {
  return {
    sessionId: SESSION,
    agentId: null,
    items,
    olderCursor: null,
    headItemId: items.at(-1)?.itemId ?? null,
    live: true,
    truncated: false,
    ...extra,
  };
}

class FakeStreamSocket implements ConversationSocket {
  sent: ClientFrame[] = [];
  live = true;
  private conversation = new Set<(frame: ConversationStreamFrame) => void>();
  private control = new Set<(frame: ReadyFrame | ResyncFrame) => void>();
  send(frame: ClientFrame): boolean {
    if (!this.live) return false;
    this.sent.push(frame);
    return true;
  }
  onConversation(listener: (frame: ConversationStreamFrame) => void) {
    this.conversation.add(listener);
    return () => this.conversation.delete(listener);
  }
  onControl(listener: (frame: ReadyFrame | ResyncFrame) => void) {
    this.control.add(listener);
    return () => this.control.delete(listener);
  }
  frame(frame: ConversationStreamFrame) {
    for (const listener of this.conversation) listener(frame);
  }
  ready() {
    this.live = true;
    for (const listener of this.control) {
      listener({ op: "ready", epoch: "ep_01J9Z3K5V7X8Y9Z0A1B2C3D4E5", seq: 0, replayed: 0 });
    }
  }
  listeners(): number {
    return this.conversation.size + this.control.size;
  }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function setup(pages: Array<ConversationPage | Promise<ConversationPage>>) {
  const socket = new FakeStreamSocket();
  const requests: Array<string | null> = [];
  const store = new ConversationStore({
    sessionId: SESSION,
    socket,
    loadPage: async (before) => {
      requests.push(before);
      const next = pages.shift();
      if (!next) throw new Error("no page");
      return next;
    },
    describeError: () => "failed",
  });
  return { socket, store, requests };
}

const ids = (store: ConversationStore) => store.getState().items.map((i) => i.itemId);

describe("conversation store", () => {
  it("loads the newest page, then subscribes after its head", async () => {
    const { socket, store } = setup([page(range(1, 3))]);
    store.start();
    await flush();
    expect(store.getState()).toMatchObject({ phase: "ready", live: true });
    expect(ids(store)).toEqual(["m1:0", "m2:0", "m3:0"]);
    expect(socket.sent).toEqual([{ op: "subscribe", sessionId: SESSION, after: "m3:0" }]);
    socket.frame({ op: "subscription", sessionId: SESSION, status: "active" });
    expect(store.getState().stream).toEqual({ status: "active", reason: null });
  });

  it("appends live items once each, ignoring other sessions", async () => {
    const { socket, store } = setup([page(range(1, 2))]);
    store.start();
    await flush();
    const frame = (items: ConversationItem[], sessionId = SESSION) =>
      socket.frame({ op: "conversation", sessionId, items, headItemId: null, reset: false });
    frame([item(3)]);
    frame([item(3), item(4)]);
    frame([item(9)], "other");
    expect(ids(store)).toEqual(["m1:0", "m2:0", "m3:0", "m4:0"]);
  });

  it("reloads the page on reset and applies frames that arrive meanwhile after it", async () => {
    let answer: (value: ConversationPage) => void = () => {};
    const reloaded = new Promise<ConversationPage>((resolve) => {
      answer = resolve;
    });
    const { socket, store, requests } = setup([page(range(1, 3)), reloaded]);
    store.start();
    await flush();
    socket.frame({
      op: "conversation",
      sessionId: SESSION,
      items: [],
      headItemId: "x",
      reset: true,
    });
    socket.frame({
      op: "conversation",
      sessionId: SESSION,
      items: [item(11), item(12)],
      headItemId: null,
      reset: false,
    });
    answer(page([item(10), item(11)]));
    await flush();
    expect(requests).toEqual([null, null]);
    expect(ids(store)).toEqual(["m10:0", "m11:0", "m12:0"]);
    // The subscription stays: no second subscribe for a reset.
    expect(socket.sent.filter((f) => f.op === "subscribe")).toHaveLength(1);
  });

  it("loads earlier pages by cursor and prepends them", async () => {
    const { store, requests } = setup([
      page(range(4, 5), { olderCursor: "c1" }),
      page(range(2, 3), { olderCursor: "c2", headItemId: null }),
      page(range(1, 1), { olderCursor: null, headItemId: null }),
    ]);
    store.start();
    await flush();
    await store.loadEarlier();
    await store.loadEarlier();
    await store.loadEarlier(); // nothing older: no request
    expect(requests).toEqual([null, "c1", "c2"]);
    expect(ids(store)).toEqual(range(1, 5).map((i) => i.itemId));
    expect(store.getState().olderCursor).toBeNull();
  });

  it("resubscribes with the last itemId it holds on every ready", async () => {
    const { socket, store } = setup([page(range(1, 2))]);
    store.start();
    await flush();
    socket.frame({
      op: "conversation",
      sessionId: SESSION,
      items: [item(3)],
      headItemId: "m3:0",
      reset: false,
    });
    socket.live = false; // the socket dropped
    socket.ready();
    expect(socket.sent.at(-1)).toEqual({ op: "subscribe", sessionId: SESSION, after: "m3:0" });
  });

  it("subscribes on the first ready when the socket was not live at load", async () => {
    const { socket, store } = setup([page([])]);
    socket.live = false;
    store.start();
    await flush();
    expect(socket.sent).toEqual([]);
    socket.ready();
    expect(socket.sent).toEqual([{ op: "subscribe", sessionId: SESSION, after: null }]);
  });

  it("shows a refusal and a failed first read", async () => {
    const { socket, store } = setup([page([])]);
    store.start();
    await flush();
    socket.frame({
      op: "subscription",
      sessionId: SESSION,
      status: "refused",
      reason: "too_many_subscriptions",
    });
    expect(store.getState().stream).toEqual({
      status: "refused",
      reason: "too_many_subscriptions",
    });
    const failing = setup([]);
    failing.store.start();
    await flush();
    expect(failing.store.getState()).toMatchObject({ phase: "failed", error: "failed" });
  });

  it("unsubscribes and stops listening on stop", async () => {
    const { socket, store } = setup([page(range(1, 1))]);
    store.start();
    await flush();
    store.stop();
    expect(socket.sent.at(-1)).toEqual({ op: "unsubscribe", sessionId: SESSION });
    expect(socket.listeners()).toBe(0);
  });

  it("restarts after stop (StrictMode remounts) and drops the stopped run's answers", async () => {
    let answerFirst: (value: ConversationPage) => void = () => {};
    const first = new Promise<ConversationPage>((resolve) => {
      answerFirst = resolve;
    });
    const { socket, store, requests } = setup([first, page(range(5, 6))]);
    store.start();
    store.stop();
    store.start();
    await flush();
    answerFirst(page(range(1, 2)));
    await flush();
    expect(requests).toEqual([null, null]);
    expect(ids(store)).toEqual(["m5:0", "m6:0"]);
    expect(socket.sent.at(-1)).toEqual({ op: "subscribe", sessionId: SESSION, after: "m6:0" });
    expect(socket.listeners()).toBe(2);
  });

  it("reads a subagent trace without a socket", async () => {
    const requests: Array<string | null> = [];
    const store = new ConversationStore({
      sessionId: SESSION,
      agentId: "a1",
      loadPage: async (before) => {
        requests.push(before);
        return page(range(1, 2), { agentId: "a1", live: false });
      },
    });
    store.start();
    await flush();
    expect(store.getState()).toMatchObject({ agentId: "a1", stream: { status: "off" } });
    expect(ids(store)).toEqual(["m1:0", "m2:0"]);
    store.stop();
  });

  it("loadUntil reads 500-item pages until the item is held", async () => {
    const limits: Array<number | undefined> = [];
    const pages = [
      page(range(7, 9), { olderCursor: "c1" }),
      page(range(4, 6), { olderCursor: "c2" }),
      page(range(1, 3)),
    ];
    const store = new ConversationStore({
      sessionId: SESSION,
      loadPage: async (_before, limit) => {
        limits.push(limit);
        return pages.shift() as ConversationPage;
      },
    });
    store.start();
    await flush();
    expect(await store.loadUntil("m5:0")).toBe("held");
    expect(ids(store)).toEqual(["m4:0", "m5:0", "m6:0", "m7:0", "m8:0", "m9:0"]);
    expect(limits).toEqual([undefined, 500]);
    expect(store.getState()).toMatchObject({ loadingEarlier: false, olderCursor: "c2" });
    expect(await store.loadUntil("m1:0")).toBe("held");
    expect(await store.loadUntil("nope:0")).toBe("missing");
    store.stop();
  });

  it("loadUntil keeps the list and shows the error when a page fails", async () => {
    const pages: Array<ConversationPage | null> = [page(range(5, 6), { olderCursor: "c1" }), null];
    const store = new ConversationStore({
      sessionId: SESSION,
      loadPage: async () => {
        const next = pages.shift();
        if (!next) throw new Error("boom");
        return next;
      },
      describeError: () => "failed",
    });
    store.start();
    await flush();
    expect(await store.loadUntil("m1:0")).toBe("failed");
    expect(ids(store)).toEqual(["m5:0", "m6:0"]);
    expect(store.getState()).toMatchObject({ error: "failed", loadingEarlier: false });
    store.stop();
  });

  it("a newer jump or a reload makes an older loadUntil stale", async () => {
    let answer: (value: ConversationPage) => void = () => {};
    const slow = new Promise<ConversationPage>((resolve) => {
      answer = resolve;
    });
    const pages: Array<ConversationPage | Promise<ConversationPage>> = [
      page(range(7, 9), { olderCursor: "c1" }),
      slow,
    ];
    const store = new ConversationStore({
      sessionId: SESSION,
      loadPage: async () => pages.shift() as ConversationPage,
    });
    store.start();
    await flush();
    const first = store.loadUntil("m1:0");
    await flush();
    expect(await store.loadUntil("m8:0")).toBe("held");
    answer(page(range(1, 6)));
    expect(await first).toBe("stale");
    expect(ids(store)).toEqual(["m7:0", "m8:0", "m9:0"]);
    expect(store.getState().loadingEarlier).toBe(false);
    store.stop();
  });

  it("loadUntil and loadEarlier wait for a reload in flight, then read from its cursor", async () => {
    let answer: (value: ConversationPage) => void = () => {};
    const reloaded = new Promise<ConversationPage>((resolve) => {
      answer = resolve;
    });
    const befores: Array<string | null> = [];
    const pages: Array<ConversationPage | Promise<ConversationPage>> = [
      page(range(7, 9), { olderCursor: "old" }),
      reloaded,
      page(range(1, 6)),
      page(range(1, 2)),
    ];
    const store = new ConversationStore({
      sessionId: SESSION,
      loadPage: async (before) => {
        befores.push(before);
        return pages.shift() as ConversationPage;
      },
    });
    store.start();
    await flush();
    void store.reload();
    const jump = store.loadUntil("m1:0");
    await flush();
    // Nothing earlier is read while the reload is in flight.
    expect(befores).toEqual([null, null]);
    answer(page(range(8, 10), { olderCursor: "fresh" }));
    expect(await jump).toBe("held");
    expect(befores).toEqual([null, null, "fresh"]);
    expect(ids(store)[0]).toBe("m1:0");
    store.stop();
  });

  it("a reload that lands while an earlier page is in flight drops that page", async () => {
    let answer: (value: ConversationPage) => void = () => {};
    const slow = new Promise<ConversationPage>((resolve) => {
      answer = resolve;
    });
    const pages: Array<ConversationPage | Promise<ConversationPage>> = [
      page(range(7, 9), { olderCursor: "old" }),
      slow,
      page(range(8, 10), { olderCursor: "fresh" }),
    ];
    const store = new ConversationStore({
      sessionId: SESSION,
      loadPage: async () => pages.shift() as ConversationPage,
    });
    store.start();
    await flush();
    const jump = store.loadUntil("m1:0");
    await flush();
    await store.reload();
    answer(page(range(1, 6)));
    expect(await jump).toBe("stale");
    expect(ids(store)).toEqual(["m8:0", "m9:0", "m10:0"]);
    expect(store.getState()).toMatchObject({ olderCursor: "fresh", loadingEarlier: false });
    store.stop();
  });

  it("a failed reload clears the loading-earlier flag", async () => {
    let fail = false;
    const store = new ConversationStore({
      sessionId: SESSION,
      loadPage: async (before) => {
        if (fail || before !== null) {
          await new Promise((r) => setTimeout(r, 5));
          if (fail) throw new Error("boom");
        }
        return page(range(5, 6), { olderCursor: "c1" });
      },
      describeError: () => "failed",
    });
    store.start();
    await flush();
    const earlier = store.loadEarlier();
    fail = true;
    await store.reload();
    await earlier;
    expect(store.getState()).toMatchObject({ loadingEarlier: false, error: "failed" });
    store.stop();
  });

  it("dedupes by itemId", () => {
    expect(appendNew(range(1, 2), [item(2), item(3), item(3)]).map((i) => i.itemId)).toEqual([
      "m1:0",
      "m2:0",
      "m3:0",
    ]);
  });
});

describe("session of the page (FB-101)", () => {
  it("keeps the page's project and title, also after a one-item status read", async () => {
    const { store } = setup([
      page(range(1, 2), { session: { projectId: "prj_1", title: "Named" } }),
      page([item(9)], { session: { projectId: "prj_1", title: "Renamed" } }),
    ]);
    expect(store.getState().session).toBeNull();
    store.start();
    await flush();
    expect(store.getState().session).toEqual({ projectId: "prj_1", title: "Named" });
    await store.refreshStatus();
    expect(store.getState().session?.title).toBe("Renamed");
  });
});

describe("refreshStatus (FB-90)", () => {
  it("takes only live and removed from a one-item read; items, cursor and loads stay", async () => {
    const { store } = setup([
      page(range(1, 3), { olderCursor: "c1" }),
      page([item(9)], { live: true, removed: true, olderCursor: "other" }),
    ]);
    store.start();
    await flush();
    const before = store.getState();
    expect(before.removed).toBe(false);
    await store.refreshStatus();
    const after = store.getState();
    expect(after.removed).toBe(true);
    expect(after.items).toEqual(before.items);
    expect(after.olderCursor).toBe("c1");
    expect(after.phase).toBe("ready");
  });

  it("a failed read changes nothing", async () => {
    const { store } = setup([page(range(1, 2), { removed: true })]);
    store.start();
    await flush();
    await store.refreshStatus();
    expect(store.getState().removed).toBe(true);
    expect(store.getState().items).toHaveLength(2);
  });

  it("asks for one item", async () => {
    const limits: Array<number | undefined> = [];
    const store = new ConversationStore({
      sessionId: SESSION,
      socket: new FakeStreamSocket(),
      loadPage: async (_before, limit) => {
        limits.push(limit);
        return page(range(1, 1));
      },
      describeError: () => "failed",
    });
    store.start();
    await flush();
    await store.refreshStatus();
    expect(limits).toEqual([undefined, 1]);
  });
});

describe("a read that fails", () => {
  it("at the start: the reload that works also subscribes", async () => {
    const socket = new FakeStreamSocket();
    const loadPage = vi
      .fn<(before: string | null) => Promise<ConversationPage>>()
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValue(page(range(1, 2)));
    const store = new ConversationStore({ sessionId: SESSION, loadPage, socket });
    store.start();
    await vi.waitFor(() => expect(store.getState().phase).toBe("failed"));
    expect(socket.sent).toEqual([]);
    await store.reload();
    expect(store.getState().phase).toBe("ready");
    expect(socket.sent).toEqual([{ op: "subscribe", sessionId: SESSION, after: "m2:0" }]);
    store.stop();
  });

  it("in a reload: live items that came meanwhile stay", async () => {
    const socket = new FakeStreamSocket();
    let fail = () => {};
    const loadPage = vi
      .fn<(before: string | null) => Promise<ConversationPage>>()
      .mockResolvedValueOnce(page(range(1, 2)))
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            fail = () => reject(new Error("down"));
          }),
      );
    const store = new ConversationStore({ sessionId: SESSION, loadPage, socket });
    store.start();
    await vi.waitFor(() => expect(store.getState().phase).toBe("ready"));
    const reload = store.reload();
    socket.frame({
      op: "conversation",
      sessionId: SESSION,
      items: range(3, 3),
      headItemId: "m3:0",
      reset: false,
    });
    fail();
    await reload;
    expect(store.getState().error).not.toBeNull();
    expect(store.getState().items.map((i) => i.itemId)).toEqual(["m1:0", "m2:0", "m3:0"]);
    store.stop();
  });
});
