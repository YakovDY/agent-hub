/** The `no-hooks` rule (hook-gap.ts): each line of it, on an injected clock. */
import { describe, expect, it } from "vitest";
import {
  createHookGapNotice,
  HOOK_GAP_LOOKBACK_MS,
  HOOK_GAP_STEADY_MS,
  HOOK_GAP_WAIT_MS,
  HookGapWatch,
} from "./hook-gap.ts";

const MIN = 60_000;

function setup() {
  const changes: boolean[] = [];
  const watch = new HookGapWatch((active) => changes.push(active));
  const live = new Set<string>(["a", "b"]);
  const tracked = (id: string) => live.has(id);
  return { watch, changes, live, tracked };
}

/** Session `id` seen idle at 0, then busy from `t` in a poll every 15 s for `HOOK_GAP_STEADY_MS`. */
function busyByPoll(w: ReturnType<typeof setup>, id: string, t: number) {
  w.watch.polled(id, false, false, 0);
  w.watch.polled(id, true, true, t);
  for (let d = 15_000; d <= HOOK_GAP_STEADY_MS; d += 15_000) {
    w.watch.polled(id, true, false, t + d);
    w.watch.evaluate(t + d, w.tracked);
  }
}

/** The busy part of `busyByPoll` without the idle poll before. */
function busyFrom(w: ReturnType<typeof setup>, id: string, t: number) {
  w.watch.polled(id, true, true, t);
  for (let d = 15_000; d <= HOOK_GAP_STEADY_MS; d += 15_000) {
    w.watch.polled(id, true, false, t + d);
    w.watch.evaluate(t + d, w.tracked);
  }
}

describe("HookGapWatch", () => {
  it("raises when a session turns busy by the poll and no hook comes for 10 minutes", () => {
    const w = setup();
    busyByPoll(w, "a", 5 * MIN);
    w.watch.evaluate(5 * MIN + HOOK_GAP_WAIT_MS - 1, w.tracked);
    expect(w.changes).toEqual([]);
    w.watch.evaluate(5 * MIN + HOOK_GAP_WAIT_MS, w.tracked);
    expect(w.changes).toEqual([true]);
    w.watch.evaluate(40 * MIN, w.tracked);
    expect(w.changes).toEqual([true]); // on change only
  });

  it("does not raise for a session idle for hours", () => {
    const w = setup();
    for (let t = 0; t < 5 * 60 * MIN; t += MIN) {
      w.watch.polled("a", false, false, t);
      w.watch.evaluate(t, w.tracked);
    }
    expect(w.changes).toEqual([]);
  });

  it("does not raise when a hook arrives within the wait", () => {
    const w = setup();
    busyByPoll(w, "a", MIN);
    w.watch.hook("a", 5 * MIN);
    w.watch.evaluate(30 * MIN, w.tracked);
    expect(w.changes).toEqual([]);
  });

  it("does not raise when a hook came up to 60 s before the poll saw the turn", () => {
    const w = setup();
    w.watch.polled("a", false, false, 0);
    w.watch.hook("a", 10 * MIN - HOOK_GAP_LOOKBACK_MS);
    busyFrom(w, "a", 10 * MIN);
    w.watch.evaluate(30 * MIN, w.tracked);
    expect(w.changes).toEqual([]);
  });

  it("raises when the last hook was older than 60 s", () => {
    const w = setup();
    w.watch.polled("a", false, false, 0);
    w.watch.hook("a", 10 * MIN - HOOK_GAP_LOOKBACK_MS - 1);
    busyFrom(w, "a", 10 * MIN);
    w.watch.evaluate(30 * MIN, w.tracked);
    expect(w.changes).toEqual([true]);
  });

  it("does not count a session first seen busy (core started mid-turn) or a busy one with no idle poll", () => {
    const w = setup();
    w.watch.polled("a", true, true, 0); // the session was never seen not busy by this process
    w.watch.polled("a", true, false, MIN);
    w.watch.evaluate(60 * MIN, w.tracked);
    expect(w.changes).toEqual([]);
  });

  it("does not count a 30-minute tool inside a turn that did send its hook", () => {
    const w = setup();
    w.watch.polled("a", false, false, 0);
    w.watch.hook("a", MIN); // UserPromptSubmit: the hub's state is busy by the hook
    for (let t = MIN; t < 40 * MIN; t += MIN) {
      w.watch.polled("a", true, false, t); // the poll agrees, no transition
      w.watch.evaluate(t, w.tracked);
    }
    expect(w.changes).toEqual([]);
  });

  it("drops a session that ended or was removed during the wait", () => {
    const w = setup();
    busyByPoll(w, "a", MIN);
    w.live.delete("a");
    w.watch.evaluate(30 * MIN, w.tracked);
    expect(w.changes).toEqual([]);
  });

  it("restarts the window after a wake", () => {
    const w = setup();
    busyByPoll(w, "a", MIN);
    w.watch.reset(); // slept for hours
    w.watch.evaluate(8 * 60 * MIN, w.tracked);
    expect(w.changes).toEqual([]);
    // After the wake it needs a fresh idle poll before a busy one counts.
    w.watch.polled("a", true, true, 8 * 60 * MIN);
    w.watch.evaluate(9 * 60 * MIN, w.tracked);
    expect(w.changes).toEqual([]);
    busyByPoll(w, "b", 9 * 60 * MIN);
    w.watch.evaluate(10 * 60 * MIN, w.tracked);
    expect(w.changes).toEqual([true]);
  });

  it("keeps evidence found before a sleep", () => {
    const w = setup();
    busyByPoll(w, "a", MIN);
    w.watch.evaluate(20 * MIN, w.tracked);
    w.watch.reset();
    expect(w.watch.isActive).toBe(true);
  });

  it("clears when a hook of an evidencing session arrives", () => {
    const w = setup();
    busyByPoll(w, "a", MIN);
    busyByPoll(w, "b", MIN);
    w.watch.evaluate(20 * MIN, w.tracked);
    w.watch.hook("a", 21 * MIN);
    expect(w.changes).toEqual([true]); // b still counts
    w.watch.hook("b", 22 * MIN);
    expect(w.changes).toEqual([true, false]);
  });

  it("ignores a hook of a session that is no evidence", () => {
    const w = setup();
    busyByPoll(w, "a", MIN);
    w.watch.evaluate(20 * MIN, w.tracked);
    w.watch.hook("b", 21 * MIN);
    expect(w.watch.isActive).toBe(true);
  });

  it("clears when no evidencing session is live any more", () => {
    const w = setup();
    busyByPoll(w, "a", MIN);
    w.watch.evaluate(20 * MIN, w.tracked);
    w.live.delete("a");
    w.watch.evaluate(21 * MIN, w.tracked);
    expect(w.changes).toEqual([true, false]);
  });

  it("does not count a short busy spell (/context: busy for about 2 polls, no hook)", () => {
    const w = setup();
    w.watch.polled("a", false, false, 0);
    w.watch.polled("a", true, true, MIN);
    w.watch.polled("a", true, false, MIN + 1000);
    w.watch.evaluate(MIN + 1000, w.tracked);
    w.watch.polled("a", false, false, MIN + 2000);
    w.watch.evaluate(MIN + 2000, w.tracked);
    w.watch.evaluate(60 * MIN, w.tracked);
    expect(w.changes).toEqual([]);
  });

  it("does not count a menu (waiting, 'dialog open') however long it stays open", () => {
    const w = setup();
    w.watch.polled("a", false, false, 0);
    for (let t = MIN; t < 3 * 60 * MIN; t += 5000) {
      w.watch.polled("a", false, false, t); // `waiting` is not busy
      w.watch.evaluate(t, w.tracked);
    }
    expect(w.changes).toEqual([]);
  });

  it("is broken by a not busy row or a missing row before the steady time", () => {
    const w = setup();
    w.watch.polled("a", false, false, 0);
    w.watch.polled("a", true, true, MIN);
    w.watch.polled("a", true, false, MIN + 30_000);
    w.watch.evaluate(MIN + 30_000, w.tracked);
    w.watch.evaluate(MIN + 40_000, w.tracked); // a poll that did not list the session
    w.watch.polled("a", true, false, MIN + 70_000);
    w.watch.evaluate(60 * MIN, w.tracked);
    expect(w.changes).toEqual([]);
  });

  it("needs at least 3 busy samples as well as 60 s", () => {
    const w = setup();
    w.watch.polled("a", false, false, 0);
    w.watch.polled("a", true, true, MIN);
    w.watch.polled("a", true, false, MIN + 70_000);
    w.watch.evaluate(MIN + 70_000, w.tracked);
    w.watch.evaluate(60 * MIN, w.tracked);
    expect(w.changes).toEqual([]);
  });

  it("raises for a hook-less turn busy for 61 s or more", () => {
    const w = setup();
    w.watch.polled("a", false, false, 0);
    w.watch.polled("a", true, true, MIN);
    w.watch.polled("a", true, false, MIN + 30_000);
    w.watch.evaluate(MIN + 30_000, w.tracked);
    w.watch.polled("a", true, false, MIN + 61_000);
    w.watch.evaluate(MIN + 61_000, w.tracked);
    w.watch.polled("a", false, false, MIN + 90_000); // it may end later: the wait stands
    w.watch.evaluate(MIN + HOOK_GAP_WAIT_MS, w.tracked);
    expect(w.changes).toEqual([true]);
  });

  it("does not count a shell-mode command (busy, then only a Stop hook)", () => {
    const w = setup();
    busyFrom(w, "a", MIN);
    w.watch.hook("a", MIN + 9_000); // Stop at the end of the command
    w.watch.evaluate(60 * MIN, w.tracked);
    expect(w.changes).toEqual([]);
  });
});

describe("createHookGapNotice", () => {
  const MINUTE = 60_000;
  const raise = (watch: HookGapWatch) => {
    watch.polled("a", false, false, 0);
    watch.polled("a", true, true, MINUTE);
    for (let d = 15_000; d <= HOOK_GAP_STEADY_MS; d += 15_000)
      watch.polled("a", true, false, MINUTE + d);
    watch.evaluate(MINUTE + HOOK_GAP_WAIT_MS, (id) => id === "a");
  };

  it("emits active and cleared once each, on change only", () => {
    const sent: boolean[] = [];
    const n = createHookGapNotice();
    n.start((notice) => sent.push(notice.active));
    raise(n.watch);
    n.watch.evaluate(20 * MINUTE, (id) => id === "a");
    expect(sent).toEqual([true]);
    n.watch.hook("a", 21 * MINUTE);
    expect(sent).toEqual([true, false]);
  });

  it("says active again at start when it became active before", () => {
    const sent: Array<{ code: string; tone: string; active: boolean }> = [];
    const n = createHookGapNotice();
    raise(n.watch);
    expect(sent).toEqual([]);
    n.start((notice) => sent.push(notice));
    expect(sent).toEqual([{ code: "no-hooks", tone: "warn", active: true }]);
  });

  it("says nothing at start when it is not active", () => {
    const sent: unknown[] = [];
    createHookGapNotice().start((notice) => sent.push(notice));
    expect(sent).toEqual([]);
  });
});
