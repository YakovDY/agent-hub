/** The `no-hooks` rule (hook-gap.ts): each line of it, on an injected clock. */
import { describe, expect, it } from "vitest";
import { HOOK_GAP_LOOKBACK_MS, HOOK_GAP_WAIT_MS, HookGapWatch } from "./hook-gap.ts";

const MIN = 60_000;

function setup() {
  const changes: boolean[] = [];
  const watch = new HookGapWatch((active) => changes.push(active));
  const live = new Set<string>(["a", "b"]);
  const tracked = (id: string) => live.has(id);
  return { watch, changes, live, tracked };
}

/** Session `id` seen idle at 0, busy at `t` through the poll. */
function busyByPoll(w: ReturnType<typeof setup>, id: string, t: number) {
  w.watch.polled(id, false, false, 0);
  w.watch.polled(id, true, true, t);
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
    w.watch.polled("a", true, true, 10 * MIN);
    w.watch.evaluate(30 * MIN, w.tracked);
    expect(w.changes).toEqual([]);
  });

  it("raises when the last hook was older than 60 s", () => {
    const w = setup();
    w.watch.polled("a", false, false, 0);
    w.watch.hook("a", 10 * MIN - HOOK_GAP_LOOKBACK_MS - 1);
    w.watch.polled("a", true, true, 10 * MIN);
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
});
