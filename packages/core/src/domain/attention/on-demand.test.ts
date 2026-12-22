/**
 * FB-83: requests whose detail is on demand, against the real store: nothing of their content in
 * the database or the log, and the read that now sits before an answer's claim cannot send an
 * answer to another request.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ErrorCodes } from "@agent-hub/contract";
import { type EventData, EventSchemas } from "@agent-hub/contract/provider/v2";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApiError } from "../../api/errors.ts";
import { EventBus } from "../../events/bus.ts";
import { createLogger } from "../../log.ts";
import { type Db, openStore } from "../../store/db.ts";
import { gatewayDetail } from "./gateway-delivery.ts";
import { PluginAttention } from "./plugin-producer.ts";
import {
  type AnswerInput,
  AttentionRequests,
  type DeliveryOutcome,
  type DetailOutcome,
} from "./requests.ts";

const T = Date.parse("2026-12-22T10:00:00.000Z");
const SECRET = "ON-DEMAND-SECRET-9c1e";

type Open = EventData<"attention.open">;

let dir: string;
let db: Db;
let requests: AttentionRequests;
let plugin: PluginAttention;
let logged: string[];
let published: string[];
let deliveries: Array<{
  key: string;
  rev: string | null | undefined;
  settle: (outcome: DeliveryOutcome) => void;
}>;
let reads: Array<{ key: string; rev: string | null; settle: (outcome: DetailOutcome) => void }>;
let ids: number;

const roster = {
  entry: () => ({ record: { provider: "ref", live: true, projectId: "prj_1" } }) as never,
  isInRoster: () => true,
};

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "ah-on-demand-"));
  db = await openStore({ path: join(dir, "hub.db"), backupDir: dir });
  db.prepare(
    "INSERT INTO projects (id, root_path, name, color, created_at, updated_at) VALUES ('prj_1', '/p', 'p', '#46A758', 0, 0)",
  ).run();
  db.prepare(
    "INSERT INTO sessions (session_id, project_id, cwd, origin, state, state_since, activity_kind, activity_since, live, holder, first_seen_at, last_activity_at, updated_at, provider) VALUES ('ref:s1', 'prj_1', '/p', 'hub', 'waiting', 0, 'calling_user', 0, 1, 'host', 0, 0, 0, 'ref')",
  ).run();
  logged = [];
  published = [];
  deliveries = [];
  reads = [];
  ids = 0;
  const bus = new EventBus({ epoch: "ep_test" });
  bus.subscribe((event) => published.push(JSON.stringify(event)));
  requests = new AttentionRequests({
    db,
    bus,
    log: createLogger({ dir: null, mirrorToStderr: true, stderr: (line) => logged.push(line) }),
    roster: { wireIfInRoster: () => null },
    desk: () => true,
    deviceName: () => null,
    now: () => T,
    newId: () => `att_${++ids}`,
    deliver: (_provider, key, _input, rev) =>
      new Promise((settle) => deliveries.push({ key, rev, settle })),
    readDetail: (_provider, key, rev) => new Promise((settle) => reads.push({ key, rev, settle })),
  });
  plugin = new PluginAttention({
    provider: "ref",
    requests,
    roster,
    drop: () => undefined,
    now: () => T,
  });
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function open(extra: Partial<Open> = {}): string {
  plugin.open("ref:s1", {
    sessionId: "ref:s1",
    key: "k1",
    kind: "permission",
    toolName: "Bash",
    answerable: true,
    onDemand: true,
    rev: "1",
    ...extra,
  });
  return newest().id;
}

const newest = () =>
  db
    .prepare("SELECT * FROM attention_requests WHERE state = 'open' ORDER BY rowid DESC LIMIT 1")
    .get() as { id: string; state: string };
const row = (id: string) =>
  db.prepare("SELECT * FROM attention_requests WHERE id = ?").get(id) as {
    state: string;
    detail_json: string | null;
    input_json: string | null;
  };

const detail: DetailOutcome = {
  kind: "ok",
  detail: {
    title: `title ${SECRET}`,
    description: `description ${SECRET}`,
    inputText: SECRET,
    cut: false,
    questions: [],
    suggestions: [{ suggestionId: "r1", label: "Always", scope: "rules", subject: null }],
  },
};

const answer = (id: string, extra: Partial<AnswerInput> = {}) =>
  requests.answer({ attentionId: id, behavior: "allow", deviceId: null, ...extra });

/** Lets the promises between two steps of an answer run. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

describe("requests with their detail on demand", () => {
  it("keeps the content out of the database, its WAL, the events and the log", async () => {
    const id = open();
    expect(row(id)).toMatchObject({ state: "open", detail_json: null, input_json: null });
    expect(requests.get(id)?.detail).toBeNull();

    const read = requests.read(id);
    reads[0]?.settle(detail);
    expect(await read).toMatchObject({ detail: { inputText: SECRET } });

    const answered = answer(id);
    expect(reads).toHaveLength(2); // nothing is cached between a read and an answer
    reads[1]?.settle(detail);
    await settle();
    expect(deliveries).toMatchObject([{ key: "k1", rev: "1" }]);
    deliveries[0]?.settle({ kind: "ok" });
    expect(await answered).toMatchObject({ ok: true, summary: { state: "answered_in_hub" } });

    const files = ["hub.db", "hub.db-wal"].map((name) => join(dir, name)).filter(existsSync);
    expect(files).toContain(join(dir, "hub.db-wal"));
    for (const file of files) expect(readFileSync(file).includes(SECRET)).toBe(false);
    db.exec("PRAGMA wal_checkpoint(FULL)");
    expect(readFileSync(join(dir, "hub.db")).includes(SECRET)).toBe(false);
    expect([...logged, ...published].join("\n")).not.toContain(SECRET);
  });

  it("delivers nothing when the request is replaced while its detail is read", async () => {
    const first = open();
    const answered = answer(first);
    const second = open({ rev: "2" });
    reads[0]?.settle(detail);
    expect(await answered).toMatchObject({ ok: false, status: 409 });
    expect(deliveries).toEqual([]);
    expect(row(first).state).toBe("gone");
    expect(row(second).state).toBe("open");
  });

  it("reads again when the same request left and came back during the read", async () => {
    const first = open();
    const answered = answer(first);
    open({ rev: "2" });
    expect(open({ rev: "1" })).toBe(first); // reopened under its own id
    reads[0]?.settle(detail);
    await settle();
    expect(deliveries).toEqual([]);
    expect(reads).toHaveLength(2);
    reads[1]?.settle(detail);
    await settle();
    expect(deliveries).toMatchObject([{ rev: "1" }]);
    deliveries[0]?.settle({ kind: "ok" });
    expect(await answered).toMatchObject({ ok: true });
  });

  it("gives two concurrent answers one delivery", async () => {
    const id = open();
    const both = [answer(id), answer(id, { behavior: "deny" })];
    expect(reads).toHaveLength(2);
    reads[0]?.settle(detail);
    reads[1]?.settle(detail);
    await settle();
    expect(deliveries).toHaveLength(1);
    deliveries[0]?.settle({ kind: "ok" });
    const outcomes = await Promise.all(both);
    expect(outcomes.map((o) => (o.ok ? 200 : o.status)).sort()).toEqual([200, 409]);
  });

  it("does not deliver a slow answer's read to the request that replaced a claimed one", async () => {
    const first = open();
    const quick = answer(first);
    const slow = answer(first);
    reads[0]?.settle(detail);
    await settle();
    const second = open({ rev: "2" }); // the old one is claimed: its end is held
    reads[1]?.settle(detail);
    deliveries[0]?.settle({ kind: "failed", why: "error" });
    expect(await quick).toMatchObject({ ok: false, status: 409 });
    expect(await slow).toMatchObject({ ok: false, status: 409 });
    expect(deliveries).toHaveLength(1);
    expect(row(second).state).toBe("open");
  });

  it("refuses the answer with 503 and keeps the request when the detail does not come", async () => {
    const id = open();
    const answered = answer(id);
    reads[0]?.settle({ kind: "failed", why: "timeout" });
    expect(await answered).toMatchObject({ ok: false, status: 503, code: "channel_failed" });
    const read = requests.read(id);
    reads[1]?.settle({ kind: "failed", why: "timeout" });
    expect(await read).toBe("unavailable");
    expect(deliveries).toEqual([]);
    expect(row(id).state).toBe("open");
  });

  it("ends the request gone when the producer no longer holds it", async () => {
    const id = open();
    const answered = answer(id);
    reads[0]?.settle({ kind: "gone" });
    expect(await answered).toMatchObject({ ok: false, status: 409 });
    expect(row(id).state).toBe("gone");

    const other = open({ key: "k2" });
    const read = requests.read(other);
    reads[1]?.settle({ kind: "gone" });
    expect(await read).toMatchObject({ summary: { state: "gone" }, detail: null });
  });

  it("does not return the detail of a request that was replaced while it was read", async () => {
    const first = open();
    const read = requests.read(first);
    open({ rev: "2" });
    reads[0]?.settle(detail);
    expect(await read).toMatchObject({ summary: { state: "gone" }, detail: null });
    expect(reads).toHaveLength(1);
  });

  it("checks the suggestion and the questions against the detail it read", async () => {
    const id = open();
    const unknown = answer(id, { suggestionId: "nope" });
    reads[0]?.settle(detail);
    expect(await unknown).toMatchObject({ ok: false, status: 400 });

    const asked = open({ key: "q", kind: "question" });
    const wrong = answer(asked, { answers: { other: "x" } });
    reads[1]?.settle({
      kind: "ok",
      detail: {
        ...detail.detail,
        questions: [{ question: "Which?", header: null, multiSelect: false, options: [] }],
      },
    });
    expect(await wrong).toMatchObject({ ok: false, code: "invalid_answers" });
    expect(deliveries).toEqual([]);
  });

  it("gives another key its own request, though the tool call and the rev are the same", () => {
    const first = open({ toolUseId: "t1" });
    plugin.resolved({ key: "k1", by: "gone" });
    // A `rev` says something only under its key: a card of `k1` must not answer `k2`.
    expect(open({ key: "k2", toolUseId: "t1" })).not.toBe(first);
    expect(row(first).state).toBe("gone");
  });

  it("keeps a plugin's own words about a request out of its outcome and the log", async () => {
    const id = open();
    const refused = answer(id);
    reads[0]?.settle(detail);
    await settle();
    deliveries[0]?.settle({
      kind: "refused",
      outcome: {
        ok: false,
        status: 422,
        code: "not_answerable",
        message: `cannot run ${SECRET}`,
        details: { answerAt: "host", command: SECRET },
      },
    });
    // The outcome is stored with its command for 24 hours.
    const outcome = await refused;
    expect(outcome).toMatchObject({ status: 422, details: { answerAt: "host" } });
    expect(JSON.stringify(outcome)).not.toContain(SECRET);

    const failed = answer(id);
    reads[1]?.settle(detail);
    await settle();
    deliveries[1]?.settle({ kind: "failed", why: `no ${SECRET}` });
    expect(await failed).toMatchObject({ status: 502 });
    const read = requests.read(id);
    reads[2]?.settle({ kind: "failed", why: `no ${SECRET}` });
    expect(await read).toBe("unavailable");
    const lost = answer(id);
    reads[3]?.settle(detail);
    await settle();
    deliveries[2]?.settle({ kind: "gone", code: `no ${SECRET}`, resolvedBy: "elsewhere" });
    expect(await lost).toMatchObject({ status: 409 });
    expect(logged.join("\n")).not.toContain(SECRET);
  });

  it("delivers nothing when the plugin goes off or stops taking answers during the read", async () => {
    const id = open();
    const off = answer(id);
    plugin.allGone("session_end");
    reads[0]?.settle(detail);
    expect(await off).toMatchObject({ ok: false, status: 409 });

    const other = open({ key: "k2" });
    const late = answer(other);
    plugin.update({ key: "k2", answerable: false });
    reads[1]?.settle(detail);
    expect(await late).toMatchObject({ ok: false, status: 422 });
    expect(deliveries).toEqual([]);
  });

  it("does not show a claimed request the content of the one that replaced it", async () => {
    const first = open();
    const answered = answer(first);
    reads[0]?.settle(detail);
    await settle();
    open({ rev: "2" });
    const read = requests.read(first);
    reads[1]?.settle(detail);
    expect(await read).toMatchObject({ summary: { id: first }, detail: null });
    deliveries[0]?.settle({ kind: "ok" });
    expect(await answered).toMatchObject({ ok: true });
  });

  it("reads the plugin's op: a timeout is a failed read, gone is gone", async () => {
    let fail = true;
    const read = gatewayDetail(() => ({
      call: async () => {
        if (fail) {
          throw new ApiError(502, ErrorCodes.channelFailed, "The provider failed.", {
            code: "timeout",
          });
        }
        return { gone: true } as never;
      },
    }));
    expect(await read("ref", "k1", "1")).toEqual({ kind: "failed", why: "timeout" });
    fail = false;
    expect(await read("ref", "k1", "1")).toEqual({ kind: "gone" });
  });

  it("refuses an open event with both or neither of detail and onDemand", () => {
    const base = {
      key: "k",
      sessionId: "s1",
      kind: "permission",
      toolName: "Bash",
      answerable: true,
    };
    const content = { inputText: "x", suggestions: [], questions: [] };
    const valid = (extra: Record<string, unknown>) =>
      EventSchemas["attention.open"].safeParse({ ...base, ...extra }).success;
    expect(valid({ detail: content })).toBe(true);
    expect(valid({ onDemand: true, rev: "1" })).toBe(true);
    expect(valid({})).toBe(false);
    expect(valid({ detail: content, onDemand: true, rev: "1" })).toBe(false);
    expect(valid({ onDemand: true })).toBe(false);
    expect(valid({ onDemand: false, detail: content })).toBe(false);
  });
});
