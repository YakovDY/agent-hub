import type { Session } from "@agent-hub/contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  checkFolder,
  groupedAsleep,
  msOfParts,
  partsOf,
  readAsleepOpen,
  readCount,
  sweepChoiceOf,
  writeAsleepOpen,
} from "./idle-settings.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

describe("sweep choice", () => {
  it("maps stored values to presets, never and custom", () => {
    expect(sweepChoiceOf(2 * HOUR)).toBe("2h");
    expect(sweepChoiceOf(12 * HOUR)).toBe("12h");
    expect(sweepChoiceOf(DAY)).toBe("24h");
    expect(sweepChoiceOf(null)).toBe("never");
    expect(sweepChoiceOf(90 * MIN)).toBe("custom");
  });
});

describe("custom duration (days, hours, minutes)", () => {
  it("turns the three fields into milliseconds", () => {
    expect(msOfParts({ days: 1, hours: 2, minutes: 30 })).toBe(DAY + 2 * HOUR + 30 * MIN);
    expect(msOfParts({ days: 0, hours: 0, minutes: 90 })).toBe(90 * MIN);
    expect(msOfParts({ days: 7, hours: 0, minutes: 0 })).toBe(7 * DAY);
  });

  it("clamps to one minute and 365 days, and reads junk as zero", () => {
    expect(msOfParts({ days: 0, hours: 0, minutes: 0 })).toBe(MIN);
    expect(msOfParts({ days: 999, hours: 0, minutes: 0 })).toBe(365 * DAY);
    expect(msOfParts({ days: 365, hours: 5, minutes: 0 })).toBe(365 * DAY);
    expect(msOfParts({ days: Number.NaN, hours: -3, minutes: 5.9 })).toBe(5 * MIN);
    expect(readCount("")).toBe(0);
    expect(readCount("abc")).toBe(0);
    expect(readCount("-4")).toBe(0);
    expect(readCount("12")).toBe(12);
  });

  it("splits a stored value back into the fields (round trip)", () => {
    expect(partsOf(DAY + 2 * HOUR + 30 * MIN)).toEqual({ days: 1, hours: 2, minutes: 30 });
    expect(partsOf(90 * MIN)).toEqual({ days: 0, hours: 1, minutes: 30 });
    for (const ms of [MIN, 59 * MIN, 25 * HOUR, 365 * DAY, 3 * DAY + 7 * MIN]) {
      expect(msOfParts(partsOf(ms))).toBe(ms);
    }
  });
});

describe("ignored folder input", () => {
  it("normalises like the core", () => {
    expect(checkFolder(" ./sandbox/ ", [])).toEqual({ ok: true, folder: "sandbox" });
    expect(checkFolder("a//b/./c", [])).toEqual({ ok: true, folder: "a/b/c" });
  });
  it("names why it refuses", () => {
    const why = (text: string, existing: string[] = []) => {
      const check = checkFolder(text, existing);
      return check.ok ? null : check.reason;
    };
    expect(why("")).toBe("empty");
    expect(why("./")).toBe("empty");
    expect(why("/etc")).toBe("absolute");
    expect(why("~/x")).toBe("absolute");
    expect(why("a/../b")).toBe("parent");
    expect(why("sandbox", ["sandbox"])).toBe("duplicate");
    expect(why("x".repeat(257))).toBe("tooLong");
    expect(
      why(
        "new",
        Array.from({ length: 32 }, (_, i) => `d${i}`),
      ),
    ).toBe("limit");
  });
});

function session(id: string, extra: Partial<Session> = {}): Session {
  return {
    sessionId: id,
    state: "asleep",
    live: false,
    attentionCount: 0,
    unseenTurnEndAt: null,
    ...extra,
  } as Session;
}

describe("groupedAsleep", () => {
  const all = [
    session("idle", { state: "idle", live: true }),
    session("a1"),
    session("a2"),
    session("ended", { state: "ended" }),
  ];

  it("folds the asleep sessions and keeps the rest", () => {
    const { shown, asleep } = groupedAsleep(all, true);
    expect(shown.map((s) => s.sessionId)).toEqual(["idle", "ended"]);
    expect(asleep.map((s) => s.sessionId)).toEqual(["a1", "a2"]);
  });

  it("folds nothing when grouping is off", () => {
    const { shown, asleep } = groupedAsleep(all, false);
    expect(shown).toHaveLength(4);
    expect(asleep).toEqual([]);
  });

  it("keeps an asleep session that still needs a look, or is open, out of the group", () => {
    const needs = [
      session("unseen", { unseenTurnEndAt: "2026-12-10T10:00:00.000Z" as Session["stateSince"] }),
      session("asks", { attentionCount: 1 }),
      session("open"),
      session("plain"),
    ];
    const { shown, asleep } = groupedAsleep(needs, true, "open");
    expect(shown.map((s) => s.sessionId)).toEqual(["unseen", "asks", "open"]);
    expect(asleep.map((s) => s.sessionId)).toEqual(["plain"]);
  });
});

describe("asleep group open state per project", () => {
  afterEach(() => vi.unstubAllGlobals());

  function fakeStorage(): Storage {
    const data = new Map<string, string>();
    return {
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => void data.set(k, v),
      removeItem: (k) => void data.delete(k),
    } as Storage;
  }

  it("remembers it per project, closed by default", () => {
    vi.stubGlobal("localStorage", fakeStorage());
    expect(readAsleepOpen("prj_A")).toBe(false);
    writeAsleepOpen("prj_A", true);
    expect(readAsleepOpen("prj_A")).toBe(true);
    expect(readAsleepOpen("prj_B")).toBe(false);
    writeAsleepOpen("prj_A", false);
    expect(readAsleepOpen("prj_A")).toBe(false);
  });

  it("survives a storage that throws or is missing", () => {
    const broken = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    vi.stubGlobal("localStorage", broken);
    expect(readAsleepOpen("prj_A")).toBe(false);
    expect(() => writeAsleepOpen("prj_A", true)).not.toThrow();
    vi.stubGlobal("localStorage", undefined);
    expect(readAsleepOpen("prj_A")).toBe(false);
    expect(() => writeAsleepOpen("prj_A", false)).not.toThrow();
  });
});

describe("countHidden (FB-66)", () => {
  const rows = [
    { projectId: "p1", relativeCwd: "" },
    { projectId: "p1", relativeCwd: ".claude/worktrees/a/sandbox/e2e" },
    { projectId: "p1", relativeCwd: "sandbox" },
    { projectId: "p1", relativeCwd: "sandbox2" },
    { projectId: "p2", relativeCwd: "sandbox" },
  ];
  it("counts the project's sessions a pattern would hide", async () => {
    const { countHidden } = await import("./idle-settings.ts");
    expect(countHidden(rows, "p1", ["**/sandbox"])).toBe(2);
    expect(countHidden(rows, "p1", ["sandbox"])).toBe(1);
    expect(countHidden(rows, "p1", [])).toBe(0);
  });
});
