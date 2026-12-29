/** FB-131: the state machine of the notices above the composer, on an injected clock. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  NOTICE_AGAIN_MS,
  NOTICE_FOLD_MS,
  NOTICE_HOLD_MS,
  NOTICE_LEAVE_MS,
  NOTICE_SILENCE_MS,
  type NoticeCondition,
  NoticeStore,
  runClock,
} from "./notices.ts";

const WARNING: NoticeCondition = { id: "warning:second_writer", tone: "warn", text: "two writers" };

let now: number;
let store: NoticeStore;

/** Lets `ms` pass, ticking at every deadline on the way. */
function pass(ms: number) {
  const end = now + ms;
  for (;;) {
    const next = store.nextIn("s");
    if (next === null || now + next > end) break;
    now += next;
    store.tick("s");
  }
  now = end;
}
const set = (...conditions: NoticeCondition[]) => store.setConditions("s", conditions);
const drawn = () =>
  store
    .list("s")
    .filter((n) => n.phase === "shown" || n.phase === "leaving")
    .map((n) => [n.phase, n.count]);
const shown = () => {
  set(WARNING);
  pass(NOTICE_HOLD_MS);
};

beforeEach(() => {
  now = 1_000_000;
  store = new NoticeStore(() => now);
});

describe("a condition", () => {
  it("shows only after it has held", () => {
    set(WARNING);
    pass(NOTICE_HOLD_MS - 1);
    expect(drawn()).toEqual([]);
    pass(1);
    expect(drawn()).toEqual([["shown", 1]]);
  });

  it("never shows while it flaps under the hold", () => {
    for (let i = 0; i < 20; i += 1) {
      set(WARNING);
      pass(NOTICE_HOLD_MS - 1_000);
      expect(drawn()).toEqual([]);
      set();
      pass(1_000);
    }
    expect(store.list("s")).toEqual([]);
  });

  it("dims for the bar's time when its cause ends, then folds away", () => {
    shown();
    set();
    expect(drawn()).toEqual([["leaving", 1]]);
    pass(NOTICE_LEAVE_MS);
    expect(store.list("s")[0]?.phase).toBe("folding");
    pass(NOTICE_FOLD_MS);
    expect(drawn()).toEqual([]);
  });

  it("stops the bar while the pointer or focus is on it, and keeps what was left", () => {
    shown();
    set();
    pass(1_000);
    store.hold("s", true);
    pass(60_000);
    expect(drawn()).toEqual([["leaving", 1]]);
    expect(store.list("s")[0]?.left).toBe(NOTICE_LEAVE_MS - 1_000);
    store.hold("s", false);
    pass(NOTICE_LEAVE_MS - 1_001);
    expect(drawn()).toEqual([["leaving", 1]]);
    pass(1);
    expect(drawn()).toEqual([]);
  });

  it("comes back to the same line with a counter while still on screen", () => {
    shown();
    set();
    pass(1_000);
    set(WARNING);
    expect(drawn()).toEqual([["shown", 2]]);
  });

  it("counts on after it folded, and holds again first; later it starts over", () => {
    shown();
    set();
    pass(60_000);
    set(WARNING);
    expect(drawn()).toEqual([]);
    pass(NOTICE_HOLD_MS);
    expect(drawn()).toEqual([["shown", 2]]);
    set();
    pass(NOTICE_AGAIN_MS);
    shown();
    expect(drawn()).toEqual([["shown", 1]]);
  });

  it("stays silent after × until it ended and the time passed", () => {
    shown();
    store.close("s", WARNING.id);
    pass(NOTICE_FOLD_MS);
    expect(drawn()).toEqual([]);
    // Time alone is not enough while the cause holds.
    pass(NOTICE_SILENCE_MS * 2);
    set(WARNING);
    expect(drawn()).toEqual([]);
    set();
    shown();
    expect(drawn()).toEqual([["shown", 1]]);
  });

  it("stays silent after × while the time has not passed, though the cause ended", () => {
    shown();
    store.close("s", WARNING.id);
    pass(NOTICE_FOLD_MS);
    set();
    set(WARNING);
    pass(NOTICE_SILENCE_MS - NOTICE_FOLD_MS - 1);
    expect(drawn()).toEqual([]);
    pass(1 + NOTICE_HOLD_MS);
    expect(drawn()).toEqual([["shown", 1]]);
  });

  it("does not count the time the chat was off screen as held", () => {
    set(WARNING);
    store.leave("s");
    pass(60_000);
    set(WARNING);
    expect(drawn()).toEqual([]);
  });

  it("is kept per session and the same array until something changes", () => {
    shown();
    const list = store.list("s");
    set(WARNING);
    store.tick("s");
    expect(store.list("s")).toBe(list);
    expect(store.list("other")).toEqual([]);
  });
});

describe("a result", () => {
  const fail = (text = "failed") => store.report("s", "error", "error", text);

  it("shows at once and stays until the action succeeds", () => {
    fail();
    pass(60 * 60_000);
    expect(drawn()).toEqual([["shown", 1]]);
    store.clear("s", "error");
    pass(NOTICE_FOLD_MS);
    expect(drawn()).toEqual([]);
  });

  it("counts a repeat, also shortly after a success, but not another text", () => {
    fail();
    fail();
    expect(drawn()).toEqual([["shown", 2]]);
    store.clear("s", "error");
    pass(1_000);
    fail();
    expect(drawn()).toEqual([["shown", 3]]);
    fail("another");
    expect(drawn()).toEqual([["shown", 1]]);
  });

  it("is gone once closed", () => {
    fail();
    store.close("s", "error");
    pass(NOTICE_FOLD_MS);
    expect(store.list("s")).toEqual([]);
    fail();
    expect(drawn()).toEqual([["shown", 1]]);
  });
});

describe("the clock and the bar", () => {
  it("arms the next timer itself when one fired early by the wall clock", () => {
    vi.useFakeTimers();
    set(WARNING);
    const stop = runClock(store, "s");
    // The timer's time passes, the store's clock lags: nothing changes yet.
    now += NOTICE_HOLD_MS - 5;
    vi.advanceTimersByTime(NOTICE_HOLD_MS + 10);
    expect(drawn()).toEqual([]);
    now += 5;
    vi.advanceTimersByTime(20);
    expect(drawn()).toEqual([["shown", 1]]);
    expect(vi.getTimerCount()).toBe(0);
    stop();
    vi.useRealTimers();
  });

  it("starts a late bar where it should be, and keeps it there while held", () => {
    shown();
    set();
    const bar = () => store.barRun("s", store.list("s")[0] as never);
    now += 1_500;
    expect(bar()).toBe(1_500);
    store.hold("s", true);
    now += 9_000;
    expect(bar()).toBe(1_500);
    store.hold("s", false);
    now += 500;
    expect(bar()).toBe(2_000);
  });

  it("lets the bar run again once a closed line no longer holds it", () => {
    shown();
    store.report("s", "error", "error", "failed");
    set();
    store.hold("s", true);
    store.close("s", "error");
    // What the rail does when the focused line is gone.
    store.hold("s", false);
    pass(NOTICE_LEAVE_MS + NOTICE_FOLD_MS);
    expect(drawn()).toEqual([]);
  });
});
