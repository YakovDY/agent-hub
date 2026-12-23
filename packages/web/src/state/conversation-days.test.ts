/** FB-109: the day dividers and the day rollover of a page left open. */
import type { ConversationItem } from "@agent-hub/contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { localDayKey, nextLocalMidnight, previousDayKey, withDays } from "./conversation-days.ts";
import { groupItems } from "./conversation-groups.ts";
import { DAY_CHECK_MS, watchDay } from "./use-today.ts";

/** A local moment in December 2026 as the wire writes it. */
function at(day: number, hour = 12, minute = 0): string {
  return new Date(2026, 11, day, hour, minute).toISOString();
}

function item(
  itemId: string,
  time: string | null,
  extra: Partial<ConversationItem> = {},
): ConversationItem {
  return {
    itemId,
    kind: "assistant_text",
    at: time,
    agentId: null,
    parentToolUseId: null,
    cut: false,
    text: itemId,
    ...extra,
  };
}

const call = (itemId: string, time: string | null) => item(itemId, time, { kind: "tool_call" });

/** `[first item of the group, its divider]`. */
function days(items: ConversationItem[]): [string | undefined, string | null][] {
  return withDays(groupItems(items)).map(({ group, day }) => [
    group.type === "item" ? group.item.itemId : group.items[0]?.itemId,
    day,
  ]);
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("withDays", () => {
  const newer = [item("c", at(22, 9)), item("d", at(23, 8))];

  it("puts one divider before the first item of each local day", () => {
    expect(days([item("a", at(21, 23, 59)), item("b", at(22, 0, 0)), ...newer])).toEqual([
      ["a", "2026-12-21"],
      ["b", "2026-12-22"],
      ["c", null],
      ["d", "2026-12-23"],
    ]);
  });

  it("moves a day's divider up when an older page brings more of that day", () => {
    expect(days(newer)[0]).toEqual(["c", "2026-12-22"]);
    expect(days([item("b", at(22, 7)), ...newer]).slice(0, 2)).toEqual([
      ["b", "2026-12-22"],
      ["c", null],
    ]);
  });

  it("never opens a day for an item without a time", () => {
    expect(days([item("x", null), item("a", at(22)), item("y", null)])).toEqual([
      ["x", null],
      ["a", "2026-12-22"],
      ["y", null],
    ]);
  });

  it("keeps a group over midnight whole, under the day of its first item with a time", () => {
    expect(
      days([
        call("t0", null),
        call("t1", at(21, 23, 59)),
        call("t2", at(22, 0, 1)),
        item("a", at(22, 0, 2)),
      ]),
    ).toEqual([
      ["t0", "2026-12-21"],
      ["a", "2026-12-22"],
    ]);
  });

  it("gives a hidden item no divider", () => {
    const hidden = item("h", at(21), { kind: "user_text", statusAsk: true });
    expect(days([hidden, item("a", at(22))])).toEqual([["a", "2026-12-22"]]);
  });

  it("opens only a later day when times are out of order", () => {
    const opened = (dates: number[]) =>
      days(dates.map((date, i) => item(String(i), at(date)))).map(([, day]) => day);
    expect(opened([23, 22, 23])).toEqual(["2026-12-23", null, null]);
    expect(opened([22, 23, 22])).toEqual(["2026-12-22", "2026-12-23", null]);
  });
});

describe("local days across a clock change", () => {
  it("counts calendar days, not 24 hours", () => {
    vi.stubEnv("TZ", "Europe/Kyiv");
    // 25 October 2026 is 25 hours long there, 29 March 23 hours.
    expect(previousDayKey("2026-10-26")).toBe("2026-10-25");
    expect(previousDayKey("2026-03-30")).toBe("2026-03-29");
    const before = new Date(2026, 9, 25, 0, 0).getTime();
    expect(nextLocalMidnight(before) - before).toBe(25 * 3_600_000);
    expect(localDayKey("2026-12-22T22:30:00.000Z")).toBe("2026-12-23");
  });
});

describe("watchDay", () => {
  function fakePage() {
    const listeners = new Map<string, () => void>();
    return {
      listeners,
      visibilityState: "visible" as DocumentVisibilityState,
      addEventListener: (type: string, listener: () => void) => listeners.set(type, listener),
      removeEventListener: (type: string) => listeners.delete(type),
      emit: (type: string) => listeners.get(type)?.(),
    };
  }

  it("rolls over at each local midnight", () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 31, 23, 59) });
    const seen: string[] = [];
    const stop = watchDay((day) => seen.push(day), fakePage() as never, fakePage() as never);
    vi.advanceTimersByTime(59_000);
    expect(seen).toEqual(["2026-12-31"]);
    vi.advanceTimersByTime(1_000);
    expect(seen.at(-1)).toBe("2027-01-01");
    vi.advanceTimersByTime(24 * 3_600_000);
    expect(seen.at(-1)).toBe("2027-01-02");
    stop();
  });

  it("looks again within ten minutes while asleep with the page visible", () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 22, 12) });
    const seen: string[] = [];
    const stop = watchDay((day) => seen.push(day), fakePage() as never, fakePage() as never);
    vi.setSystemTime(new Date(2026, 11, 24, 8));
    vi.advanceTimersByTime(DAY_CHECK_MS);
    expect(seen.at(-1)).toBe("2026-12-24");
    stop();
  });

  it("checks on visibility, focus and pageshow, and stops cleanly", () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 22, 12) });
    const page = fakePage();
    const win = fakePage();
    const seen: string[] = [];
    const stop = watchDay((day) => seen.push(day), page as never, win as never);
    // The computer slept: the clock moved, the timer did not fire.
    for (const [day, event] of [
      [24, "visibilitychange"],
      [25, "focus"],
      [26, "pageshow"],
    ] as const) {
      vi.setSystemTime(new Date(2026, 11, day, 8));
      (event === "visibilitychange" ? page : win).emit(event);
      expect(seen.at(-1)).toBe(`2026-12-${day}`);
    }
    expect(vi.getTimerCount()).toBe(1);
    stop();
    expect(vi.getTimerCount()).toBe(0);
    expect(page.listeners.size + win.listeners.size).toBe(0);
  });
});
