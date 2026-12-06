import { type EventEnvelope, EventTypes, type WatchdogLogEntry } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { t } from "../i18n/uk.ts";
import { kindText, liveEntry, mergeLog, needsRefetch, WatchdogLog } from "./WatchdogLog.tsx";

describe("WatchdogLog", () => {
  it("starts in the loading state before the first page arrives", () => {
    const html = renderToStaticMarkup(
      <WatchdogLog sessionId="s1" loadPage={async () => ({ items: [], nextBefore: null })} />,
    );
    expect(html).toContain(t("common.loading"));
    expect(html).toContain(`aria-label="${t("watchdog.label")}"`);
    expect(html).not.toContain(t("watchdog.older"));
  });

  it("names every log kind in words and passes an unknown one through as its code", () => {
    expect(kindText("silence_start")).toBe(t("watchdog.kind.silence_start"));
    expect(kindText("flagged")).toBe(t("watchdog.kind.flagged"));
    expect(kindText("false_alarm")).toBe(t("watchdog.kind.false_alarm"));
    expect(kindText("false_alarm_undone")).toBe(t("watchdog.kind.false_alarm_undone"));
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

  it("puts live rows with the same time first (newest first, like the paged read)", () => {
    const t = "2026-12-03T10:00:00.000Z";
    const first = mergeLog([row(1, t)], [row(2, t)], "live");
    expect(ids(mergeLog(first, [row(3, t)], "live"))).toEqual(["3", "2", "1"]);
  });

  it("keeps the current rows first for a page merge with the same time", () => {
    const t = "2026-12-03T10:00:00.000Z";
    expect(ids(mergeLog([row(2, t)], [row(1, t)]))).toEqual(["2", "1"]);
  });

  it("pages in older rows after a live row and sorts across times", () => {
    const live = mergeLog([], [row(5, "2026-12-03T10:00:05.000Z")], "live");
    const older = mergeLog(live, [row(2, "2026-12-03T10:00:02.000Z")]);
    expect(ids(older)).toEqual(["5", "2"]);
  });
});

describe("needsRefetch", () => {
  it("is true only when the roster returns to live from resyncing", () => {
    expect(needsRefetch("resyncing", "live")).toBe(true);
    expect(needsRefetch("live", "live")).toBe(false);
    expect(needsRefetch("loading", "live")).toBe(false);
    expect(needsRefetch("live", "resyncing")).toBe(false);
    expect(needsRefetch(null, null)).toBe(false);
  });
});

describe("liveEntry", () => {
  const entry: WatchdogLogEntry = {
    id: "wdg_00000000000000000000000001",
    sessionId: "s1",
    agentId: "a1",
    episodeId: null,
    at: "2026-12-03T10:00:00.000Z",
    kind: "flagged",
    fromState: null,
    toState: null,
    reason: null,
    detail: {},
  };
  const event = (type: string, data: unknown): EventEnvelope =>
    ({ type, seq: 1, epoch: "e", at: entry.at, data }) as unknown as EventEnvelope;

  it("takes a watchdog.logged entry of this session only", () => {
    expect(liveEntry(event(EventTypes.watchdogLogged, { entry }), "s1")).toEqual(entry);
    expect(liveEntry(event(EventTypes.watchdogLogged, { entry }), "s2")).toBeNull();
    expect(liveEntry(event(EventTypes.subagentUpdated, { entry }), "s1")).toBeNull();
    expect(liveEntry(event(EventTypes.watchdogLogged, { nope: 1 }), "s1")).toBeNull();
  });
});
