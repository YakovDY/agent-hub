import { describe, expect, it } from "vitest";
import { formatWeekRange, isoWeekOf, shiftWeek, weekStart } from "./metrics-week.ts";

describe("ISO week helpers (UTC)", () => {
  it("finds the Monday of a week", () => {
    expect(new Date(weekStart("2026-W51") as number).toISOString()).toBe(
      "2026-12-14T00:00:00.000Z",
    );
    expect(new Date(weekStart("2026-W01") as number).toISOString()).toBe(
      "2025-12-29T00:00:00.000Z",
    );
    expect(weekStart("2025-W53")).toBeNull();
    expect(weekStart("2020-W53")).not.toBeNull();
    expect(weekStart("nonsense")).toBeNull();
  });

  it("names the week of a date", () => {
    expect(isoWeekOf(new Date("2026-12-15T10:00:00Z"))).toBe("2026-W51");
    expect(isoWeekOf(new Date("2026-12-14T00:00:00Z"))).toBe("2026-W51");
    expect(isoWeekOf(new Date("2026-12-13T23:59:00Z"))).toBe("2026-W50");
    expect(isoWeekOf(new Date("2027-01-01T12:00:00Z"))).toBe("2026-W53");
  });

  it("steps across year ends", () => {
    expect(shiftWeek("2026-W51", 1)).toBe("2026-W52");
    expect(shiftWeek("2026-W52", 1)).toBe("2026-W53");
    expect(shiftWeek("2026-W53", 1)).toBe("2027-W01");
    expect(shiftWeek("2027-W01", -1)).toBe("2026-W53");
    expect(shiftWeek("bad", 1)).toBe("bad");
  });

  it("writes the range in words", () => {
    expect(formatWeekRange("2026-W51")).toBe("14–20 груд. 2026");
    expect(formatWeekRange("2026-W49")).toBe("30 лист. – 6 груд. 2026");
    expect(formatWeekRange("2026-W53")).toBe("28 груд. 2026 – 3 січ. 2027");
    expect(formatWeekRange("2027-W01")).toBe("4–10 січ. 2027");
  });
});
