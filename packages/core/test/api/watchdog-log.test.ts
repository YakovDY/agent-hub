/**
 * E04 story 4 over HTTP: `subagents.markFalseAlarm` (requirement 1: token, 404, 409,
 * idempotency by commandId) and `GET /api/v1/sessions/{sessionId}/watchdog` (requirement 2:
 * newest first, paging by `before`, 404, `watchdog.logged` when a row is committed), with
 * entries validated against the contract.
 */
import {
  CommandRejected,
  ErrorEnvelope,
  EventTypes,
  SubagentsMarkFalseAlarmAccepted,
  WatchdogLogEntry,
  WatchdogLogPage,
} from "@agent-hub/contract";
import { afterEach, describe, expect, it } from "vitest";
import { type AskHarness, createAskHarness } from "../support/ask-harness.ts";
import { newCommandId } from "../support/device-client.ts";

describe("watchdog false alarm and log over HTTP (story 4.4)", () => {
  let h: AskHarness;
  afterEach(async () => {
    await h?.close();
    h = undefined as never;
  });

  async function flagged(): Promise<string> {
    h = await createAskHarness();
    h.startAgent("a1");
    h.agentTool("a1", "t1");
    h.hook("Stop");
    h.tick(30_000);
    const id = h.one("a1").episode?.episodeId;
    if (!id) throw new Error("no episode");
    return id;
  }

  const mark = (episodeId: string, falseAlarm: boolean, commandId = newCommandId(), agent = "a1") =>
    h.client.command("subagents.markFalseAlarm", {
      commandId,
      sessionId: h.sessionId,
      agentId: agent,
      episodeId,
      falseAlarm,
    });

  const log = (query = "", token: string | undefined = h.client.token ?? undefined) =>
    h.client.http({
      method: "GET",
      url: `/api/v1/sessions/${h.sessionId}/watchdog${query}`,
      ...(token === undefined ? {} : { token }),
    });

  it("req 1: the command marks, undoes and re-marks; 404 and 409 refusals; token required", async () => {
    const episodeId = await flagged();
    const first = await mark(episodeId, true);
    expect(first.status).toBe(200);
    expect(SubagentsMarkFalseAlarmAccepted.parse(first.body).result).toEqual({
      episodeId,
      falseAlarm: true,
    });
    expect(h.one("a1").episode?.falseAlarm).toBe(true);
    expect((await mark(episodeId, false)).status).toBe(200);
    expect(h.one("a1").episode?.falseAlarm).toBe(false);
    expect((await mark(episodeId, true)).status).toBe(200);
    expect(h.logRows().map((r) => r.kind)).toEqual(
      expect.arrayContaining(["false_alarm", "false_alarm_undone"]),
    );
    expect(h.logRows().filter((r) => r.kind.startsWith("false_alarm"))).toHaveLength(3);

    // Idempotent by commandId: the stored answer comes back, no second row.
    const commandId = newCommandId();
    const a = await mark(episodeId, false, commandId);
    const b = await mark(episodeId, false, commandId);
    expect(b.body).toEqual(a.body);
    expect(h.logRows().filter((r) => r.kind.startsWith("false_alarm"))).toHaveLength(4);

    const unknown = await mark(episodeId, true, newCommandId(), "nope");
    expect(unknown.status).toBe(404);
    expect(CommandRejected.parse(unknown.body).error.code).toBe("subagent_not_found");
    const neverFlagged = await mark("epi_00000000000000000000000000", true);
    expect(neverFlagged.status).toBe(409);
    expect(CommandRejected.parse(neverFlagged.body).error.code).toBe("episode_not_flagged");
    expect((await mark("bad", true)).status).toBe(400);
    const noToken = await h.client.command(
      "subagents.markFalseAlarm",
      {
        commandId: newCommandId(),
        sessionId: h.sessionId,
        agentId: "a1",
        episodeId,
        falseAlarm: true,
      },
      null,
    );
    expect(noToken.status).toBe(401);
  });

  it("req 2: the log is newest first, pages by before, and needs a token and a known session", async () => {
    const episodeId = await flagged();
    await mark(episodeId, true);
    await mark(episodeId, false);
    const all = WatchdogLogPage.parse((await log()).body);
    expect(all.nextBefore).toBeNull();
    const kinds = all.items.map((e) => e.kind);
    expect(kinds.slice(0, 2)).toEqual(["false_alarm_undone", "false_alarm"]);
    expect(kinds).toEqual(
      expect.arrayContaining(["tracked", "silence_start", "flagged", "false_alarm"]),
    );
    for (const entry of all.items) WatchdogLogEntry.parse(entry);
    // Oldest last.
    expect(kinds.at(-1)).toBe("tracked");

    const p1 = WatchdogLogPage.parse((await log("?limit=2")).body);
    expect(p1.items.map((e) => e.id)).toEqual(all.items.slice(0, 2).map((e) => e.id));
    expect(p1.nextBefore).toBe(p1.items[1]?.id);
    const p2 = WatchdogLogPage.parse((await log(`?limit=2&before=${p1.nextBefore}`)).body);
    expect(p2.items.map((e) => e.id)).toEqual(all.items.slice(2, 4).map((e) => e.id));
    const rest = WatchdogLogPage.parse((await log(`?limit=100&before=${p2.nextBefore}`)).body);
    expect(rest.nextBefore).toBeNull();
    expect([...p1.items, ...p2.items, ...rest.items].map((e) => e.id)).toEqual(
      all.items.map((e) => e.id),
    );

    expect(
      (await h.client.http({ method: "GET", url: `/api/v1/sessions/${h.sessionId}/watchdog` }))
        .status,
    ).toBe(401);
    expect((await log("?before=wdg_nope")).status).toBe(400);
    expect((await log("?limit=0")).status).toBe(400);
    const missing = await h.client.http({
      method: "GET",
      url: "/api/v1/sessions/nope/watchdog",
      token: h.client.token ?? "",
    });
    expect(missing.status).toBe(404);
    expect(ErrorEnvelope.parse(missing.body).error.code).toBe("session_not_found");
  });

  it("req 2: a committed row is announced once as watchdog.logged, after the write", async () => {
    h = await createAskHarness();
    h.startAgent("a1");
    h.agentTool("a1", "t1");
    h.hook("Stop");
    h.events.length = 0;
    h.tick(15_000); // silence_start
    const logged = h.events.filter((e) => e.type === EventTypes.watchdogLogged);
    expect(logged).toHaveLength(1);
    const entry = WatchdogLogEntry.parse(
      ((logged[0] as { data: unknown }).data as { entry: unknown }).entry,
    );
    expect(entry).toMatchObject({ kind: "silence_start", agentId: "a1", sessionId: h.sessionId });
    // The row is already in the store when the event leaves.
    const stored = WatchdogLogPage.parse((await log()).body).items.map((e) => e.id);
    expect(stored).toContain(entry.id);
  });
});
