import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  checkPending,
  noteSent,
  PENDING_SHOW_MS,
  PendingStore,
  shownPending,
  turnOver,
} from "./pending-messages.ts";

const items = (...ids: string[]) => ids.map((itemId) => ({ itemId }));

let store: PendingStore;
const send = (session: string, id: string) =>
  store.add(session, { agentMessageId: id, text: `text ${id}`, files: [] });
const phases = (session: string) => store.list(session).map((m) => [m.agentMessageId, m.phase]);
const shown = (session: string, held = items()) =>
  shownPending(store.list(session), held).map((m) => m.agentMessageId);

beforeEach(() => {
  vi.useFakeTimers();
  store = new PendingStore();
});
afterEach(() => vi.useRealTimers());

describe("sent messages the agent has not read (FB-120)", () => {
  it("shows only after a short delay", () => {
    send("s", "a");
    expect(shown("s")).toEqual([]);
    vi.advanceTimersByTime(PENDING_SHOW_MS);
    expect(shown("s")).toEqual(["a"]);
  });

  it("never shows one whose item came within the delay", () => {
    send("s", "a");
    store.settle("s", items("x:0", "a:0"), false);
    vi.advanceTimersByTime(PENDING_SHOW_MS);
    expect(store.list("s")).toEqual([]);
  });

  it("goes when an item with its id arrives, and only then", () => {
    send("s", "a");
    vi.advanceTimersByTime(PENDING_SHOW_MS);
    store.settle("s", items("x:0", "ab:0"), false);
    expect(shown("s")).toEqual(["a"]);
    // Not drawn beside its item, even before the store is told.
    expect(shown("s", items("a:1"))).toEqual([]);
    store.settle("s", items("x:0", "ab:0", "a:0"), false);
    expect(store.list("s")).toEqual([]);
  });

  it("keeps their order and each session its own", () => {
    send("s", "a");
    send("t", "c");
    send("s", "b");
    send("s", "a");
    vi.advanceTimersByTime(PENDING_SHOW_MS);
    expect(shown("s")).toEqual(["a", "b"]);
    expect(shown("t")).toEqual(["c"]);
    store.settle("t", items("a:0"), false);
    expect(shown("s")).toEqual(["a", "b"]);
    expect(shown("t")).toEqual(["c"]);
  });

  it("drops one sent before the oldest item the page holds", () => {
    send("s", "a");
    store.settle("s", items("x:0"), true);
    store.settle("s", items("x:0", "y:0"), true);
    expect(store.list("s")).toHaveLength(1);
    store.settle("s", items("z:0"), true);
    expect(store.list("s")).toEqual([]);
  });

  it("after the turn: one read, then says it is not visible", async () => {
    send("s", "a");
    const read = vi.fn(async () => ({ items: items("x:0") }));
    const reload = vi.fn();
    await checkPending(store, "s", ["a"], read, reload);
    expect(read).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
    expect(phases("s")).toEqual([["a", "unseen"]]);
    // The delay that was still running does not make it wait again.
    vi.advanceTimersByTime(PENDING_SHOW_MS);
    expect(phases("s")).toEqual([["a", "unseen"]]);
  });

  it("after the turn: loads an item the view missed", async () => {
    send("s", "a");
    send("s", "b");
    const reload = vi.fn();
    await checkPending(store, "s", ["a", "b"], async () => ({ items: items("a:0") }), reload);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(phases("s")).toEqual([
      ["a", "held"],
      ["b", "unseen"],
    ]);
  });

  it("after the turn: a failed read says the same; a cancelled one says nothing", async () => {
    send("s", "a");
    const failed = () => Promise.reject(new Error("offline"));
    await checkPending(store, "s", ["a"], failed, vi.fn(), () => true);
    expect(phases("s")).toEqual([["a", "held"]]);
    await checkPending(store, "s", ["a"], failed, vi.fn());
    expect(phases("s")).toEqual([["a", "unseen"]]);
  });

  it("keeps nothing without the id in the answer", () => {
    noteSent(store, "s", { delivery: "host", messageId: "msg_1" }, "hi", []);
    noteSent(store, "s", undefined, "hi", []);
    expect(store.list("s")).toEqual([]);
    noteSent(store, "s", { agentMessageId: "a" }, "hi", ["notes.txt"]);
    expect(store.list("s")).toMatchObject([{ agentMessageId: "a", files: ["notes.txt"] }]);
  });

  it("after the turn: takes the user's item with the same text, under another id", async () => {
    store.add("s", { agentMessageId: "a", text: "go on", files: [] });
    const old = { itemId: "o:0", kind: "user_text" as const, text: "go on" };
    const last = { itemId: "l:0", kind: "assistant_text" as const, text: "done" };
    store.settle("s", [old, last], false);
    const own = { itemId: "own-1", kind: "user_text" as const, text: "go on" };
    await checkPending(store, "s", ["a"], async () => ({ items: [old, last, own] }), vi.fn());
    expect(store.list("s")).toEqual([]);
    // The older one alone is not it.
    store.add("s", { agentMessageId: "b", text: "go on", files: [] });
    store.settle("s", [old, last], false);
    await checkPending(store, "s", ["b"], async () => ({ items: [old, last] }), vi.fn());
    expect(phases("s")).toEqual([["b", "unseen"]]);
  });

  it("keeps no slash command", () => {
    noteSent(store, "s", { agentMessageId: "a" }, "/compact", []);
    expect(store.list("s")).toEqual([]);
  });

  it("takes a turn as over unless the session works or waits", () => {
    expect(["working", "waiting"].map((state) => turnOver({ state }))).toEqual([false, false]);
    expect(["idle", "asleep", "ended"].map((state) => turnOver({ state }))).toEqual([
      true,
      true,
      true,
    ]);
    expect(turnOver(undefined)).toBe(true);
  });
});
