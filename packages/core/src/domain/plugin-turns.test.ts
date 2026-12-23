/**
 * FB-49 P12: the turn and hub-message ledger of plugins, against the real answer ledger.
 */
import { createHash } from "node:crypto";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSandbox, type Sandbox } from "../../test/support/sandbox.ts";
import { createLogger } from "../log.ts";
import { type Db, openStore } from "../store/db.ts";
import { AnswerLedger } from "./metrics/answers.ts";
import { PluginTurns, TURN_MAX_AGE_MS } from "./plugin-turns.ts";

const T = Date.parse("2026-12-19T10:00:00.000Z");
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const iso = (ms: number) => new Date(ms).toISOString();

describe("PluginTurns", () => {
  let sandbox: Sandbox;
  let db: Db;
  let now: number;
  let records: Map<
    string,
    {
      provider: string;
      projectId: string;
      lastTurnEndAt: number | null;
      firstSeenAt: number;
      holder: string | null;
    }
  >;
  let marks: Array<[string, number]>;
  let drops: string[];
  let turns: PluginTurns;

  const hubMessages = () =>
    db.prepare("SELECT session_id, kind, matched_at FROM hub_messages").all() as Array<{
      session_id: string;
      kind: string;
      matched_at: number | null;
    }>;
  const metrics = (name: string) =>
    db
      .prepare("SELECT origin, ended_at FROM metric_events WHERE name = ? ORDER BY ended_at")
      .all(name) as Array<{ origin: string; ended_at: number }>;

  function create(start = T): PluginTurns {
    now = start;
    return new PluginTurns({
      answers: new AnswerLedger({
        db,
        log: createLogger({ dir: null, mirrorToStderr: true, stderr: () => undefined }),
        now: () => now,
      }),
      roster: {
        entry: (id: string) => (records.get(id) ? { record: records.get(id) } : undefined),
      } as never,
      clock: { wall: () => now },
      setTurnEnd: (_p, id, at) => {
        marks.push([id, at]);
        const r = records.get(id);
        if (r) r.lastTurnEndAt = at;
      },
      drop: (p, ev, code) => drops.push(`${p}:${ev}:${code}`),
    });
  }

  beforeEach(async () => {
    sandbox = createSandbox("plugin-turns");
    db = await openStore({ path: join(sandbox.root, "hub.db"), backupDir: sandbox.root });
    db.exec("PRAGMA foreign_keys = OFF");
    records = new Map([
      [
        "ref:s1",
        {
          provider: "ref",
          projectId: "prj_1",
          lastTurnEndAt: null,
          firstSeenAt: T - 10_000,
          holder: null,
        },
      ],
    ]);
    marks = [];
    drops = [];
    turns = create();
  });

  afterEach(() => {
    db.close();
    sandbox.remove();
  });

  it("without a hash: a short turn that ends before the op's result is the hub's, a launch too", () => {
    turns = create();
    const ledger = turns.ledgerFor("ref");
    const message = ledger.begin("message", "hi", "ref:s1");
    now += 10;
    turns.started("ref", "ref:s1", iso(now));
    now += 10;
    turns.ended("ref", "ref:s1", iso(now));
    ledger.commit(message, { channel: "host" });
    now += 10;
    const launch = ledger.begin("launch", "go", null);
    now += 10;
    const base = records.get("ref:s1");
    if (base) records.set("ref:s9", { ...base, lastTurnEndAt: null, firstSeenAt: now });
    turns.started("ref", "ref:s9", iso(now));
    now += 10;
    turns.ended("ref", "ref:s9", iso(now));
    ledger.commit(launch, { sessionId: "ref:s9", channel: "host" });
    expect(metrics("turn.end").map((row) => row.origin)).toEqual(["hub", "hub"]);
  });

  it("without a hash: a message taken into a running turn does not claim a turn much later", () => {
    turns = create();
    const ledger = turns.ledgerFor("ref");
    ledger.commit(ledger.begin("message", "steer", "ref:s1"), { channel: "host" });
    now += 3_600_000;
    turns.started("ref", "ref:s1", iso(now));
    now += 10;
    turns.ended("ref", "ref:s1", iso(now));
    expect(metrics("turn.end").map((row) => row.origin)).toEqual(["elsewhere"]);
  });

  it("a turn without a hash is the hub's right after a hub message, else started elsewhere", () => {
    turns = create();
    const ledger = turns.ledgerFor("ref");
    const ticket = ledger.begin("message", "hi", "ref:s1");
    now += 10;
    turns.started("ref", "ref:s1", iso(now));
    ledger.commit(ticket, { channel: "host" });
    now += 10;
    turns.ended("ref", "ref:s1", iso(now));
    now += 10;
    turns.started("ref", "ref:s1", iso(now));
    now += 10;
    turns.ended("ref", "ref:s1", iso(now));
    expect(metrics("turn.end").map((row) => row.origin)).toEqual(["hub", "elsewhere"]);
  });

  it("a hub message and its turn: one matched hub_messages row, one answer.message hub row, turn.end hub", () => {
    const ledger = turns.ledgerFor("ref");
    const ticket = ledger.begin("message", "do it", "ref:s1");
    // the plugin's turn starts before the op's result
    turns.started("ref", "ref:s1", iso(now), sha("do it"));
    ledger.commit(ticket, { channel: "host" });
    now += 1_000;
    turns.ended("ref", "ref:s1", iso(now));
    expect(hubMessages()).toEqual([{ session_id: "ref:s1", kind: "message", matched_at: T }]);
    expect(metrics("answer.message")).toHaveLength(1);
    expect(metrics("answer.message")[0]?.origin).toBe("hub");
    expect(metrics("turn.end")).toEqual([{ origin: "hub", ended_at: T + 1_000 }]);
    expect(marks).toEqual([["ref:s1", T + 1_000]]);
  });

  it("a hash counts as hub once, a repeat or another hash is elsewhere; no hash is not counted", () => {
    const ledger = turns.ledgerFor("ref");
    ledger.commit(ledger.begin("message", "a", "ref:s1"), { channel: "host" });
    turns.started("ref", "ref:s1", iso(now), sha("a"));
    now += 1_000;
    turns.started("ref", "ref:s1", iso(now), sha("a"));
    now += 1_000;
    turns.started("ref", "ref:s1", iso(now), sha("typed in the app"));
    now += 1_000;
    turns.started("ref", "ref:s1", iso(now));
    expect(
      metrics("answer.message")
        .map((m) => m.origin)
        .sort(),
    ).toEqual(["elsewhere", "elsewhere", "hub"]);
  });

  it("a failed op counts nothing", () => {
    const ledger = turns.ledgerFor("ref");
    ledger.abort(ledger.begin("message", "x", "ref:s1"));
    turns.started("ref", "ref:s1", iso(now), sha("x"));
    expect(hubMessages()).toEqual([]);
    expect(metrics("answer.message").map((m) => m.origin)).toEqual(["elsewhere"]);
  });

  it("a launch: the turn starts before the op's result, the hash binds the session first seen after it", () => {
    const ledger = turns.ledgerFor("ref");
    const ticket = ledger.begin("launch", "hello", null);
    records.set("ref:new", {
      provider: "ref",
      projectId: "prj_1",
      lastTurnEndAt: null,
      firstSeenAt: now + 5,
      holder: null,
    });
    turns.started("ref", "ref:new", iso(now + 10), sha("hello"));
    ledger.commit(ticket, { sessionId: "ref:new", channel: "host" });
    expect(hubMessages()).toMatchObject([{ session_id: "ref:new", kind: "launch" }]);
    expect(hubMessages()[0]?.matched_at).not.toBeNull();
  });

  it("a launch that failed counts nothing; a session seen before the launch does not bind it", () => {
    const ledger = turns.ledgerFor("ref");
    const failed = ledger.begin("launch", "hi", null);
    ledger.abort(failed);
    const kept = ledger.begin("launch", "hi", null);
    now += 100;
    turns.started("ref", "ref:s1", iso(now), sha("hi")); // firstSeenAt is older than the launch
    ledger.abort(kept);
    expect(hubMessages()).toEqual([]);
  });

  it("an interrupt is recorded", () => {
    turns.ledgerFor("ref").interrupt("ref:s1", "host");
    expect(metrics("answer.interrupt")).toHaveLength(1);
  });

  it("the watchdog's ask is a hub_messages row of kind watchdog and no answer metric", () => {
    const ledger = turns.ledgerFor("ref");
    ledger.commit(ledger.begin("watchdog", "status?", "ref:s1"), { channel: "host" });
    expect(hubMessages()).toMatchObject([{ kind: "watchdog" }]);
    expect(metrics("answer.watchdog")).toEqual([]);
  });

  it("turn.ended: a repeated or older at is ignored, a future at is now, older than 24 h is dropped", () => {
    turns.ended("ref", "ref:s1", iso(now));
    turns.ended("ref", "ref:s1", iso(now));
    turns.ended("ref", "ref:s1", iso(now - 5_000));
    expect(metrics("turn.end")).toHaveLength(1);
    turns.ended("ref", "ref:s1", iso(now + 3_600_000));
    expect(marks.at(-1)).toEqual(["ref:s1", now]);
    // a future at is now: not newer than the counted `now`
    expect(metrics("turn.end")).toHaveLength(1);
    now += 10;
    turns.ended("ref", "ref:s1", iso(now - TURN_MAX_AGE_MS - 1));
    expect(drops).toContain("ref:turn.ended:too_old");
    expect(metrics("turn.end")).toHaveLength(1);
  });

  it("an idle upsert that moved the roster mark first does not lose the turn (A1)", () => {
    const r = records.get("ref:s1");
    if (r) r.lastTurnEndAt = T; // the roster already holds this end
    turns.ended("ref", "ref:s1", iso(T));
    expect(metrics("turn.end")).toHaveLength(1);
    expect(marks).toEqual([]); // the mark is not newer, setTurnEnd is not called
  });

  it("with no memory, an end from before this core started moves the mark but is not counted", () => {
    turns = create(T + 3_600_000);
    turns.ended("ref", "ref:s1", iso(T + 1_000));
    expect(marks).toEqual([["ref:s1", T + 1_000]]);
    expect(metrics("turn.end")).toEqual([]);
    now += 1_000;
    turns.ended("ref", "ref:s1", iso(now));
    expect(metrics("turn.end")).toHaveLength(1);
  });

  it("sessionGone keeps the counted end and start, drops the ask rule's flag", () => {
    turns.started("ref", "ref:s1", iso(now), sha("p"));
    now += 1;
    turns.ended("ref", "ref:s1", iso(now));
    expect(turns.parent("ref:s1").turnEnded).toBe(true);
    turns.sessionGone("ref:s1");
    expect(turns.parent("ref:s1").turnEnded).toBe(false);
    turns.ended("ref", "ref:s1", iso(now)); // a resync after a crash
    expect(metrics("turn.end")).toHaveLength(1);
    const before = metrics("answer.message").length;
    turns.started("ref", "ref:s1", iso(now - 10), sha("p"));
    expect(metrics("answer.message")).toHaveLength(before);
  });

  it("turn.started clears the ask rule's flag; an old or foreign one is dropped", () => {
    turns.ended("ref", "ref:s1", iso(now));
    now += 1_000;
    turns.started("ref", "ref:s1", iso(now));
    expect(turns.parent("ref:s1").turnEnded).toBe(false);
    turns.started("ref", "ref:s1", iso(now - TURN_MAX_AGE_MS - 5_000));
    turns.started("oth", "ref:s1", iso(now));
    turns.started("ref", "nope", iso(now));
    expect(drops).toEqual([
      "ref:turn.started:too_old",
      "oth:turn.started:session_unknown",
      "ref:turn.started:session_unknown",
    ]);
  });

  it("a composed message is matched by what the agent got, and keeps the agent's own id", () => {
    records.set("s1", {
      provider: "claude",
      projectId: "prj_A",
      lastTurnEndAt: null,
      firstSeenAt: T,
      holder: "host",
    });
    const ledger = turns.ledgerFor("claude");
    const ticket = ledger.begin("message", "look", "s1", "msg_1");
    turns.composed("claude", "s1", "msg_1", sha("look\n\nfiles"));
    turns.started("claude", "s1", iso(now), sha("look\n\nfiles"));
    ledger.commit(ticket, { channel: "host", agentMessageId: "uuid-1" });
    expect(
      db.prepare("SELECT prompt_sha256, sdk_uuid, matched_at FROM hub_messages").all(),
    ).toEqual([{ prompt_sha256: sha("look\n\nfiles"), sdk_uuid: "uuid-1", matched_at: now }]);
    expect(metrics("answer.message")).toEqual([{ origin: "hub", ended_at: now }]);
    // Settled: a late or foreign announcement changes nothing.
    turns.composed("claude", "s1", "msg_1", sha("other"));
    turns.composed("ref", "s1", "msg_2", sha("other"));
    expect(drops).toEqual([
      "claude:message.composed:message_unknown",
      "ref:message.composed:message_unknown",
    ]);
  });

  it("an end with `mark: false` counts the turn and leaves the unseen mark alone", () => {
    records.set("s1", {
      provider: "claude",
      projectId: "prj_A",
      lastTurnEndAt: null,
      firstSeenAt: T,
      holder: null,
    });
    turns.ended("claude", "s1", iso(now), false);
    expect(marks).toEqual([]);
    expect(metrics("turn.end")).toEqual([{ origin: "elsewhere", ended_at: now }]);
  });

  it("two prompts taken in the same millisecond are both counted, a replay is not", () => {
    const ledger = turns.ledgerFor("ref");
    for (const text of ["a", "b"]) {
      ledger.commit(ledger.begin("message", text, "ref:s1"), { channel: "host" });
    }
    turns.started("ref", "ref:s1", iso(now), sha("a"));
    turns.started("ref", "ref:s1", iso(now), sha("b"));
    turns.started("ref", "ref:s1", iso(now), sha("b"));
    expect(hubMessages().map((one) => one.matched_at)).toEqual([now, now]);
    expect(metrics("answer.message").every((one) => one.origin === "hub")).toBe(true);
  });
});
