/**
 * FB-49 P12: the generic attention producer of a plugin, against the real request store and a
 * stub roster. Every row of the plan's attention matrix.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EventEnvelope } from "@agent-hub/contract";
import type { EventData } from "@agent-hub/contract/provider/v2";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventBus } from "../../events/bus.ts";
import { createLogger } from "../../log.ts";
import { type Db, openStore } from "../../store/db.ts";
import { contentHash, detailOf, PluginAttention } from "./plugin-producer.ts";
import { AttentionRequests, type DeliveryOutcome } from "./requests.ts";

const T = Date.parse("2026-12-19T10:00:00.000Z");

type Open = EventData<"attention.open">;

interface Call {
  provider: string;
  key: string;
  suggestionId?: string | undefined;
  rev?: string | null | undefined;
  settle: (outcome: DeliveryOutcome) => void;
}

let dir: string;
let db: Db;
let requests: AttentionRequests;
let events: EventEnvelope[];
let calls: Call[];
let drops: string[];
let live: Map<string, { provider: string; live: boolean }>;
let ids: number;
let waits: Array<{ censored?: boolean }>;

const roster = {
  entry: (sessionId: string) => {
    const s = live.get(sessionId);
    return s ? ({ record: { ...s, projectId: "prj_1" } } as never) : undefined;
  },
  isInRoster: (sessionId: string) => live.has(sessionId),
};

function producer(provider: string): PluginAttention {
  return new PluginAttention({
    provider,
    requests,
    roster,
    drop: (ev, code) => drops.push(`${provider}:${ev}:${code}`),
    now: () => T,
  });
}

function open(extra: Partial<Open> = {}): Open {
  return {
    sessionId: "ref:s1",
    key: "k1",
    kind: "permission",
    toolName: "Edit",
    answerable: true,
    detail: { inputText: "edit a.ts", suggestions: [], questions: [] },
    ...extra,
  } as Open;
}

function addSession(id: string, provider: string): void {
  live.set(id, { provider, live: true });
  db.prepare(
    "INSERT INTO sessions (session_id, project_id, cwd, origin, state, state_since, activity_kind, activity_since, live, holder, first_seen_at, last_activity_at, updated_at, provider) VALUES (?, 'prj_1', '/p', 'hub', 'waiting', 0, 'calling_user', 0, 1, 'host', 0, 0, 0, ?)",
  ).run(id, provider);
}

const idOf = (key: string, provider = "ref"): string => {
  const row = db
    .prepare(
      "SELECT a.id FROM attention_requests a JOIN sessions s ON s.session_id = a.session_id WHERE a.host_request_id = ? AND s.provider = ? ORDER BY a.opened_at DESC, a.rowid DESC",
    )
    .get(key, provider) as { id: string } | undefined;
  return row?.id ?? "";
};

const stateOf = (id: string): string =>
  (db.prepare("SELECT state FROM attention_requests WHERE id = ?").get(id) as { state: string })
    .state;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "ah-plugin-attn-"));
  db = await openStore({ path: join(dir, "hub.db"), backupDir: dir });
  db.prepare(
    "INSERT INTO projects (id, root_path, name, color, created_at, updated_at) VALUES ('prj_1', '/p', 'p', '#46A758', 0, 0)",
  ).run();
  live = new Map();
  events = [];
  calls = [];
  drops = [];
  ids = 0;
  waits = [];
  const bus = new EventBus({ epoch: "ep_test" });
  bus.subscribe((event) => events.push(event));
  requests = new AttentionRequests({
    db,
    bus,
    log: createLogger({ dir: null, mirrorToStderr: true, stderr: () => undefined }),
    roster: { wireIfInRoster: () => null },
    desk: () => true,
    deviceName: () => null,
    now: () => T,
    newId: () => `att_${++ids}`,
    answers: { attention: () => undefined, attentionWait: (wait) => void waits.push(wait) },
    deliver: (provider, key, input, rev) =>
      new Promise((settle) =>
        calls.push({ provider, key, suggestionId: input.suggestionId, rev, settle }),
      ),
  });
  addSession("ref:s1", "ref");
  addSession("oth:s1", "oth");
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const answer = (id: string) =>
  requests.answer({ attentionId: id, behavior: "allow", deviceId: null });

describe("plugin attention producer", () => {
  it("opens, delivers one answer, the second gets 409, detail and input end NULL", async () => {
    const p = producer("ref");
    p.open("ref:s1", open());
    const id = idOf("k1");
    expect(requests.count("ref:s1")).toBe(1);
    const first = answer(id);
    const second = answer(id);
    expect(calls).toHaveLength(1);
    calls[0]?.settle({ kind: "ok" });
    expect(await first).toMatchObject({ ok: true });
    expect(await second).toMatchObject({ ok: false, status: 409, code: "already_resolved" });
    const row = db
      .prepare("SELECT detail_json, input_json FROM attention_requests WHERE id = ?")
      .get(id) as { detail_json: string | null; input_json: string | null };
    expect(row).toEqual({ detail_json: null, input_json: null });
  });

  it("a failed delivery leaves the request open (502)", async () => {
    producer("ref").open("ref:s1", open());
    const pending = answer(idOf("k1"));
    calls[0]?.settle({ kind: "failed", why: "closed" });
    expect(await pending).toMatchObject({ ok: false, status: 502 });
    expect(requests.count("ref:s1")).toBe(1);
  });

  it("two providers with the same key: two requests, each resolves only its own", () => {
    const a = producer("ref");
    const b = producer("oth");
    a.open("ref:s1", open());
    b.open("oth:s1", open({ sessionId: "oth:s1" }));
    expect(requests.count("ref:s1")).toBe(1);
    expect(requests.count("oth:s1")).toBe(1);
    a.resolved({ sessionId: "ref:s1", key: "k1", by: "elsewhere" } as never);
    expect(requests.count("ref:s1")).toBe(0);
    expect(requests.count("oth:s1")).toBe(1);
    b.sessionGone("oth:s1");
    expect(requests.count("oth:s1")).toBe(0);
  });

  it("a repeated open with the same content opens nothing, only refreshes answerability", () => {
    const p = producer("ref");
    p.open("ref:s1", open());
    const id = idOf("k1");
    p.open("ref:s1", open({ answerable: false }));
    expect(idOf("k1")).toBe(id);
    expect(requests.openSummaries()).toHaveLength(1);
    expect(requests.openSummaries()[0]?.channel).toBe("none");
    p.update({ sessionId: "ref:s1", key: "k1", answerable: true } as never);
    expect(requests.openSummaries()[0]?.channel).toBe("host");
  });

  it("the same key with other content ends the old request gone and opens a new id", () => {
    const p = producer("ref");
    p.open("ref:s1", open());
    const first = idOf("k1");
    p.open("ref:s1", open({ detail: { inputText: "rm -rf", suggestions: [], questions: [] } }));
    const second = idOf("k1");
    expect(second).not.toBe(first);
    expect(stateOf(first)).toBe("gone");
    expect(stateOf(second)).toBe("open");
  });

  it("another title or description is other content; a request without them hashes as before", () => {
    const p = producer("ref");
    const detail = { inputText: "x", suggestions: [], questions: [] };
    expect(contentHash("s", open({ detail }))).toBe(
      contentHash("s", open({ detail: { ...detail, title: null, description: null, cut: false } })),
    );
    p.open("ref:s1", open({ detail: { ...detail, description: "reads a file" } }));
    const first = idOf("k1");
    p.open("ref:s1", open({ detail: { ...detail, description: "deletes a file" } }));
    expect(idOf("k1")).not.toBe(first);
    expect(stateOf(first)).toBe("gone");
  });

  it("other content for the same tool call never reopens the old id, by the same or another key", async () => {
    const attention = producer("ref");
    attention.open("ref:s1", open({ toolUseId: "tu1" }));
    const first = idOf("k1");
    attention.open(
      "ref:s1",
      open({ toolUseId: "tu1", detail: { inputText: "rm -rf", suggestions: [], questions: [] } }),
    );
    const second = requests.openSummaries()[0]?.id;
    expect(second).not.toBe(first);
    expect(stateOf(first)).toBe("gone");
    // An answer on its way from the old card reaches nothing.
    expect(await answer(first)).toMatchObject({ ok: false, status: 409 });
    expect(calls).toHaveLength(0);
    attention.resolved({ key: "k1", by: "gone" });
    attention.open(
      "ref:s1",
      open({
        key: "k2",
        toolUseId: "tu1",
        detail: { inputText: "third", suggestions: [], questions: [] },
      }),
    );
    expect([first, second]).not.toContain(requests.openSummaries()[0]?.id);
  });

  it("a request re-sent while an answer is in flight stays open when the delivery fails", async () => {
    const attention = producer("ref");
    attention.open("ref:s1", open());
    const pending = answer(idOf("k1"));
    attention.sessionGone("ref:s1");
    attention.open("ref:s1", open());
    calls[0]?.settle({ kind: "failed", why: "x" });
    expect(await pending).toMatchObject({ ok: false, status: 502 });
    expect(requests.openSummaries()).toHaveLength(1);
  });

  it("answerable withdrawn while an answer is in flight holds after a failed delivery", async () => {
    const attention = producer("ref");
    attention.open("ref:s1", open());
    const pending = answer(idOf("k1"));
    attention.update({ key: "k1", answerable: false });
    calls[0]?.settle({ kind: "failed", why: "x" });
    await pending;
    expect(requests.openSummaries()[0]).toMatchObject({ answerable: false, answerAt: "host" });
  });

  it("session end: requests end gone; a claimed one holds, an in-flight answer gets 409", async () => {
    const p = producer("ref");
    p.open("ref:s1", open());
    p.open("ref:s1", open({ key: "k2" }));
    const claimed = answer(idOf("k1"));
    p.sessionGone("ref:s1");
    expect(stateOf(idOf("k2"))).toBe("gone");
    expect(stateOf(idOf("k1"))).toBe("open");
    calls[0]?.settle({ kind: "failed", why: "closed" });
    expect(await claimed).toMatchObject({ ok: false, status: 409 });
    expect(stateOf(idOf("k1"))).toBe("gone");
  });

  it("the plugin back with the same key and content reopens the resolved row under its id", () => {
    const p = producer("ref");
    p.open("ref:s1", open());
    const id = idOf("k1");
    p.allGone("session_end");
    expect(stateOf(id)).toBe("gone");
    p.open("ref:s1", open());
    expect(idOf("k1")).toBe(id);
    expect(stateOf(id)).toBe("open");
  });

  it("drops an unknown, foreign or not-live session; one code each", () => {
    const p = producer("ref");
    p.open("nope", open({ sessionId: "nope" }));
    p.open("oth:s1", open({ sessionId: "oth:s1" }));
    live.set("ref:s1", { provider: "ref", live: false });
    p.open("ref:s1", open());
    expect(requests.openSummaries()).toHaveLength(0);
    expect(drops).toEqual(Array(3).fill("ref:attention.open:session_unknown"));
  });

  it("drops over the cap of 100 open requests", () => {
    const p = producer("ref");
    for (let i = 0; i < 101; i += 1) p.open("ref:s1", open({ key: `k${i}` }));
    expect(requests.openSummaries()).toHaveLength(100);
    expect(drops).toContain("ref:attention.open:too_many");
  });

  it("an unknown suggestion is 400, nothing is delivered, the request stays open", async () => {
    producer("ref").open(
      "ref:s1",
      open({
        detail: {
          inputText: "x",
          suggestions: [{ suggestionId: "s1", label: "Always", scope: "rules", subject: "Edit" }],
          questions: [],
        },
      }),
    );
    const id = idOf("k1");
    const refused = await requests.answer({
      attentionId: id,
      behavior: "allow",
      deviceId: null,
      suggestionId: "nope",
    });
    expect(refused).toMatchObject({ ok: false, status: 400 });
    expect(calls).toHaveLength(0);
    expect(requests.count("ref:s1")).toBe(1);
    const pending = requests.answer({
      attentionId: id,
      behavior: "allow",
      deviceId: null,
      suggestionId: "s1",
    });
    expect(calls[0]?.suggestionId).toBe("s1");
    calls[0]?.settle({ kind: "ok" });
    expect(await pending).toMatchObject({ ok: true });
  });

  it("by gone ends gone, by elsewhere answered_elsewhere; an unknown key is ignored", () => {
    const p = producer("ref");
    p.open("ref:s1", open());
    p.open("ref:s1", open({ key: "k2" }));
    p.resolved({ sessionId: "ref:s1", key: "k1", by: "gone" } as never);
    p.resolved({ sessionId: "ref:s1", key: "k2", by: "elsewhere" } as never);
    p.resolved({ sessionId: "ref:s1", key: "zzz", by: "gone" } as never);
    expect(stateOf(idOf("k1"))).toBe("gone");
    expect(stateOf(idOf("k2"))).toBe("answered_elsewhere");
  });

  it("an update of an unknown key is dropped with a code", () => {
    producer("ref").update({ sessionId: "ref:s1", key: "zzz", answerable: true } as never);
    expect(drops).toEqual(["ref:attention.update:request_unknown"]);
  });

  it("answerAtCode follows the plugin's text and the summary carries it", () => {
    const p = producer("ref");
    p.open("ref:s1", open({ answerable: false, answerAtCode: "in_app" } as never));
    expect((requests.openSummaries()[0] as { answerAtCode?: string }).answerAtCode).toBe("in_app");
    p.update({ sessionId: "ref:s1", key: "k1", answerAtCode: "elsewhere" } as never);
    expect((requests.openSummaries()[0] as { answerAtCode?: string }).answerAtCode).toBe(
      "elsewhere",
    );
  });

  it("a wait with an offline gap of its machine is marked, another one is not", () => {
    const p = producer("ref");
    for (const key of ["gap", "whole"]) p.open("ref:s1", open({ key }));
    const set = (answerable: boolean, answerAtCode: string | null) =>
      p.update({ sessionId: "ref:s1", key: "gap", answerable, answerAtCode } as never);
    set(false, "machine_offline");
    set(true, null);
    for (const key of ["gap", "whole"]) {
      p.resolved({ sessionId: "ref:s1", key, by: "elsewhere" } as never);
    }
    expect(waits.map((wait) => wait.censored)).toEqual([true, false]);
  });

  it("kindGone ends only the withdrawn kind", () => {
    const p = producer("ref");
    p.open("ref:s1", open());
    p.open("ref:s1", open({ key: "q1", kind: "question" } as never));
    p.kindGone("question", "reconcile");
    expect(stateOf(idOf("k1"))).toBe("open");
    expect(stateOf(idOf("q1"))).toBe("gone");
  });

  it("cuts a long inputText on a character boundary", () => {
    producer("ref").open(
      "ref:s1",
      open({ detail: { inputText: "é".repeat(60_000), suggestions: [], questions: [] } }),
    );
    const detail = requests.get(idOf("k1"))?.detail;
    expect(detail?.cut).toBe(true);
    expect(detail?.inputText).not.toContain("\uFFFD");
  });

  describe("rev (FB-49 P13)", () => {
    it("is echoed in the answer of its request; without one nothing is sent", async () => {
      const p = producer("ref");
      p.open("ref:s1", open({ rev: "r1" }));
      const pending = answer(idOf("k1"));
      expect(calls[0]?.rev).toBe("r1");
      calls[0]?.settle({ kind: "ok" });
      await pending;
      p.open("ref:s1", open({ key: "k2" }));
      const plain = answer(idOf("k2"));
      expect(calls[1]?.rev).toBeNull();
      calls[1]?.settle({ kind: "ok" });
      await plain;
    });

    it("another rev under the same key is another request: the old ends gone, the new keeps its rev", async () => {
      const p = producer("ref");
      p.open("ref:s1", open({ rev: "r1" }));
      const first = idOf("k1");
      p.open("ref:s1", open({ rev: "r1" }));
      expect(idOf("k1")).toBe(first);
      p.open("ref:s1", open({ rev: "r2" }));
      const second = idOf("k1");
      expect(second).not.toBe(first);
      expect(stateOf(first)).toBe("gone");
      const pending = answer(second);
      expect(calls[0]?.rev).toBe("r2");
      calls[0]?.settle({ kind: "ok" });
      await pending;
      // A rev appearing or vanishing is a change as well.
      p.open("ref:s1", open({ key: "k3", rev: "x" }));
      const third = idOf("k3");
      p.open("ref:s1", open({ key: "k3" }));
      expect(idOf("k3")).not.toBe(third);
      expect(stateOf(third)).toBe("gone");
    });

    it("a request without a rev hashes as before P13", () => {
      const data = open();
      const withUndefined = { ...data, rev: undefined } as Open;
      expect(contentHash("ref:s1", withUndefined)).toBe(contentHash("ref:s1", data));
      expect(contentHash("ref:s1", { ...data, rev: "r" })).not.toBe(contentHash("ref:s1", data));
    });

    it("lives while the request is open and is dropped when it resolves", async () => {
      const p = producer("ref");
      p.open("ref:s1", open({ rev: "r1" }));
      const row = requests.openSummaries()[0];
      expect(row).toBeDefined();
      p.resolved({ sessionId: "ref:s1", key: "k1", by: "elsewhere" } as never);
      const gone = db
        .prepare("SELECT * FROM attention_requests WHERE host_request_id = 'k1'")
        .get() as never;
      expect(p.revOf(gone)).toBeNull();
    });
  });
});

describe("a plugin's detail", () => {
  it("keeps a title and a description, and says what was already cut", () => {
    const base = { inputText: "x", questions: [], suggestions: [] };
    expect(detailOf(base)).toMatchObject({ title: null, description: null, cut: false });
    expect(detailOf({ ...base, title: "t", description: "d", cut: true })).toMatchObject({
      title: "t",
      description: "d",
      cut: true,
    });
  });
});

describe("a plugin that was off", () => {
  it("opens its on-demand request again under the same id (a machine's worker restarted)", () => {
    const data = open({ detail: undefined, onDemand: true, rev: "att:1" });
    const first = producer("ref");
    first.open("ref:s1", data);
    const id = idOf("k1");
    first.allGone("session_end");
    expect(stateOf(id)).toBe("gone");
    first.open("ref:s1", data);
    expect(idOf("k1")).toBe(id);
    expect(stateOf(id)).toBe("open");
  });
});
