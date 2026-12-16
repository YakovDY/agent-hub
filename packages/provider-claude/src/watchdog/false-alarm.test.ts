/**
 * E04 story 4 requirement 1 (AD-67, AD-68) at the domain level: the false-alarm mark of a
 * flagged episode, its undo, the rows, metrics and events it leaves, and its rebuild on restart.
 */
import { EventTypes, WatchdogLogEntry } from "@agent-hub/contract";
import { loadEpisodes } from "@agent-hub/core/internal/store/watchdog-events";
import { afterEach, describe, expect, it } from "vitest";
import {
  ASK_SCALED,
  type AskHarness,
  createAskHarness,
  NoFiles,
} from "../../../core/test/support/ask-harness.ts";
import { DEFAULT_WATCHDOG_CONFIG, WatchdogDomain } from "./domain.ts";

describe("watchdog false alarms (story 4.4)", () => {
  let h: AskHarness;
  afterEach(async () => {
    await h?.close();
    h = undefined as never;
  });

  /** A flagged background subagent `a1` (silent at 15 s, flagged at 30 s). */
  async function flagged(): Promise<string> {
    h = await createAskHarness();
    h.startAgent("a1");
    h.agentTool("a1", "t1");
    h.hook("Stop");
    h.tick(30_000);
    expect(h.one("a1").state).toBe("flagged_stuck");
    const id = h.one("a1").episode?.episodeId;
    if (!id) throw new Error("no episode");
    return id;
  }

  const markRows = () =>
    h.api.db
      .prepare(
        "SELECT origin, detail FROM metric_events WHERE name = 'subagent.false_alarm' ORDER BY id",
      )
      .all() as Array<{ origin: string; detail: string }>;

  it("req 1: mark, undo and mark again follow the episode, log rows and one metric each", async () => {
    const episodeId = await flagged();
    const before = h.events.length;
    expect(h.api.watchdog.markFalseAlarm(h.sessionId, "a1", episodeId, true)).toEqual({
      ok: true,
      episodeId,
      falseAlarm: true,
    });
    expect(h.one("a1").episode?.falseAlarm).toBe(true);
    expect(h.api.watchdog.markFalseAlarm(h.sessionId, "a1", episodeId, false).ok).toBe(true);
    expect(h.one("a1").episode?.falseAlarm).toBe(false);
    expect(h.api.watchdog.markFalseAlarm(h.sessionId, "a1", episodeId, true).ok).toBe(true);
    expect(h.one("a1").episode?.falseAlarm).toBe(true);

    const rows = h.logRows().filter((r) => r.kind.startsWith("false_alarm"));
    expect(rows.map((r) => r.kind)).toEqual(["false_alarm", "false_alarm_undone", "false_alarm"]);
    expect(rows.map((r) => r.detail)).toEqual([
      { falseAlarm: true },
      { falseAlarm: false },
      { falseAlarm: true },
    ]);
    expect(rows.every((r) => r.episodeId === episodeId && r.agentId === "a1")).toBe(true);
    expect(markRows()).toEqual([
      { origin: "marked", detail: episodeId },
      { origin: "undone", detail: episodeId },
      { origin: "marked", detail: episodeId },
    ]);
    // `subagent.updated` follows the summary; one `watchdog.logged` per row, after the write.
    const fresh = h.events.slice(before);
    expect(fresh.filter((e) => e.type === EventTypes.subagentUpdated)).toHaveLength(3);
    const logged = fresh.filter((e) => e.type === EventTypes.watchdogLogged);
    const entries = logged.map((e) => WatchdogLogEntry.parse((e.data as { entry: unknown }).entry));
    expect(entries.map((entry) => entry.kind)).toEqual([
      "false_alarm",
      "false_alarm_undone",
      "false_alarm",
    ]);
    expect(entries.every((entry) => entry.agentId === "a1")).toBe(true);
  });

  it("req 1: the same value again is idempotent (no new row, metric or event)", async () => {
    const episodeId = await flagged();
    h.api.watchdog.markFalseAlarm(h.sessionId, "a1", episodeId, true);
    const rows = h.logRows().length;
    const events = h.events.length;
    expect(h.api.watchdog.markFalseAlarm(h.sessionId, "a1", episodeId, true)).toEqual({
      ok: true,
      episodeId,
      falseAlarm: true,
    });
    expect(h.logRows()).toHaveLength(rows);
    expect(h.events).toHaveLength(events);
    expect(markRows()).toHaveLength(1);
    // Undo when nothing is marked any more is a no-op too.
    h.api.watchdog.markFalseAlarm(h.sessionId, "a1", episodeId, false);
    const afterUndo = h.logRows().length;
    expect(afterUndo).toBe(rows + 1);
    expect(h.api.watchdog.markFalseAlarm(h.sessionId, "a1", episodeId, false).ok).toBe(true);
    expect(h.logRows()).toHaveLength(afterUndo);
    expect(markRows()).toHaveLength(2);
  });

  it("req 1: an episode that never flagged, an unknown episode and an unknown subagent are refused", async () => {
    h = await createAskHarness();
    h.startAgent("a1");
    h.agentTool("a1", "t1");
    h.hook("Stop");
    h.tick(15_000); // silent, not yet flagged
    const open = h.one("a1").episode?.episodeId ?? "";
    expect(h.one("a1").state).toBe("silent");
    expect(h.api.watchdog.markFalseAlarm(h.sessionId, "a1", open, true)).toEqual({
      ok: false,
      status: 409,
      code: "episode_not_flagged",
    });
    expect(
      h.api.watchdog.markFalseAlarm(h.sessionId, "a1", "epi_00000000000000000000000000", true),
    ).toMatchObject({ ok: false, status: 409, code: "episode_not_flagged" });
    expect(h.api.watchdog.markFalseAlarm(h.sessionId, "nope", open, true)).toEqual({
      ok: false,
      status: 404,
      code: "subagent_not_found",
    });
    expect(h.kinds()).not.toContain("false_alarm");
    expect(markRows()).toEqual([]);
  });

  it("req 1: an earlier flagged episode is marked from the store, the summary stays", async () => {
    const first = await flagged();
    // The subagent recovers and goes silent again: a second episode, flagged too.
    h.agentHook("PostToolUse", "a1", { tool_name: "Bash", tool_use_id: "t1" });
    h.agentTool("a1", "t2");
    h.tick(30_000);
    const second = h.one("a1").episode?.episodeId;
    expect(second).not.toBe(first);
    expect(h.one("a1").state).toBe("flagged_stuck");
    const events = h.events.length;
    expect(h.api.watchdog.markFalseAlarm(h.sessionId, "a1", first, true)).toMatchObject({
      ok: true,
      falseAlarm: true,
    });
    expect(h.one("a1").episode).toMatchObject({ episodeId: second, falseAlarm: false });
    expect(h.events.slice(events).filter((e) => e.type === EventTypes.subagentUpdated)).toEqual([]);
    expect(h.logRows().filter((r) => r.kind === "false_alarm")).toMatchObject([
      { episodeId: first },
    ]);
    // Idempotent from the store rows too.
    h.api.watchdog.markFalseAlarm(h.sessionId, "a1", first, true);
    expect(h.logRows().filter((r) => r.kind === "false_alarm")).toHaveLength(1);
  });

  it("req 1: a restart rebuilds falseAlarm from the last false_alarm row", async () => {
    const episodeId = await flagged();
    h.api.watchdog.markFalseAlarm(h.sessionId, "a1", episodeId, true);
    h.api.watchdog.markFalseAlarm(h.sessionId, "a1", episodeId, false);
    h.api.watchdog.markFalseAlarm(h.sessionId, "a1", episodeId, true);
    expect([...loadEpisodes(h.api.db).values()]).toMatchObject([{ episodeId, falseAlarm: true }]);
    h.api.watchdog.markFalseAlarm(h.sessionId, "a1", episodeId, false);
    expect([...loadEpisodes(h.api.db).values()]).toMatchObject([{ episodeId, falseAlarm: false }]);
  });
  it("req 1: a domain rebuilt on the same store shows episode.falseAlarm in its summary", async () => {
    const episodeId = await flagged();
    h.api.watchdog.markFalseAlarm(h.sessionId, "a1", episodeId, true);
    const rebooted = new WatchdogDomain({
      db: h.api.db,
      bus: h.api.bus,
      log: h.api.log,
      roster: h.api.roster,
      files: new NoFiles(),
      config: { ...DEFAULT_WATCHDOG_CONFIG, ...ASK_SCALED },
    });
    rebooted.boot();
    const summary = rebooted.summaries(Date.now()).find((s) => s.agentId === "a1");
    expect(summary?.episode).toMatchObject({ episodeId, falseAlarm: true });
    rebooted.stop();
  });

  it("a store read error answers 500 internal, not episode_not_flagged", async () => {
    const first = await flagged();
    h.agentHook("PostToolUse", "a1", { tool_name: "Bash", tool_use_id: "t1" });
    h.agentTool("a1", "t2");
    h.tick(30_000);
    h.api.db.exec("DROP TABLE watchdog_events");
    expect(h.api.watchdog.markFalseAlarm(h.sessionId, "a1", first, true)).toEqual({
      ok: false,
      status: 500,
      code: "internal",
    });
  });
});
