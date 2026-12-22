import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPacer, PACE_WINDOW_MS } from "./pace.ts";

describe("the event budget", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("runs at once while there is room, then in order in the next window", async () => {
    const pace = createPacer(2);
    const ran: string[] = [];
    for (const name of ["a", "b", "c", "d"]) pace.send(() => ran.push(name));
    expect(ran).toEqual(["a", "b"]);
    expect(pace.room()).toBe(0);
    await vi.advanceTimersByTimeAsync(PACE_WINDOW_MS - 1);
    expect(ran).toEqual(["a", "b"]);
    await vi.advanceTimersByTimeAsync(300);
    expect(ran).toEqual(["a", "b", "c", "d"]);
  });

  it("keeps one waiting event per key, counts what goes at once, and drops all on stop", async () => {
    const pace = createPacer(1);
    const ran: string[] = [];
    pace.now(() => ran.push("now"));
    pace.send(() => ran.push("old"), "s1");
    pace.send(() => ran.push("new"), "s1");
    await vi.advanceTimersByTimeAsync(PACE_WINDOW_MS + 300);
    expect(ran).toEqual(["now", "new"]);
    pace.send(() => ran.push("never"));
    pace.stop();
    await vi.advanceTimersByTimeAsync(2 * PACE_WINDOW_MS);
    expect(ran).toEqual(["now", "new"]);
  });
});
