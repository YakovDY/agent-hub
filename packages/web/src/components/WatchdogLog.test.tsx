import type { WatchdogLogEntry } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { kindText, mergeLog, WatchdogLog } from "./WatchdogLog.tsx";

describe("WatchdogLog", () => {
  it("starts in the loading state before the first page arrives", () => {
    const html = renderToStaticMarkup(
      <WatchdogLog sessionId="s1" loadPage={async () => ({ items: [], nextBefore: null })} />,
    );
    expect(html).toContain("Loading…");
    expect(html).toContain('aria-label="Watchdog log"');
    expect(html).not.toContain("Older");
  });

  it("names every log kind in words and passes an unknown one through as its code", () => {
    expect(kindText("silence_start")).toBe("went quiet");
    expect(kindText("flagged")).toBe("flagged stuck");
    expect(kindText("false_alarm")).toBe("marked not stuck");
    expect(kindText("false_alarm_undone")).toBe("not-stuck mark undone");
    expect(kindText("future_kind")).toBe("future_kind");
  });
});

describe("mergeLog", () => {
  const row = (n: number, at: string): WatchdogLogEntry => ({
    id: `wdg_0000000000000000000000000${n}`,
    sessionId: "s1",
    agentId: "a1",
    episodeId: null,
    at,
    kind: "tracked",
    fromState: null,
    toState: null,
    reason: null,
    detail: {},
  });
  const ids = (rows: readonly WatchdogLogEntry[]) => rows.map((r) => r.id.slice(-1));

  it("puts a live row first, an older page last and drops duplicates", () => {
    const page = [row(3, "2026-12-03T10:00:03.000Z"), row(2, "2026-12-03T10:00:02.000Z")];
    const live = mergeLog(page, [row(4, "2026-12-03T10:00:04.000Z")]);
    expect(ids(live)).toEqual(["4", "3", "2"]);
    const older = mergeLog(live, [
      row(2, "2026-12-03T10:00:02.000Z"),
      row(1, "2026-12-03T10:00:01.000Z"),
    ]);
    expect(ids(older)).toEqual(["4", "3", "2", "1"]);
    // A live row that is also in the first page shows once.
    expect(ids(mergeLog(page, [row(3, "2026-12-03T10:00:03.000Z")]))).toEqual(["3", "2"]);
  });

  it("keeps the given order for rows with the same time", () => {
    const t = "2026-12-03T10:00:00.000Z";
    expect(ids(mergeLog([row(2, t)], [row(1, t)]))).toEqual(["2", "1"]);
  });
});
