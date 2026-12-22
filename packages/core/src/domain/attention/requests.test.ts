/**
 * The generic attention store (FB-49 P3a, AD-107) with a fake producer: no Claude types, so it
 * proves a second provider can open requests, be answered and resolve them.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AttentionChannel, ErrorCodes, type EventEnvelope } from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventBus } from "../../events/bus.ts";
import { createLogger } from "../../log.ts";
import { type Db, openStore } from "../../store/db.ts";
import {
  type AnswerInput,
  type AnswerOutcome,
  type AttentionOpenInput,
  type AttentionProducer,
  AttentionRequests,
  type DeliveryOutcome,
  type Held,
} from "./requests.ts";

const T = Date.parse("2026-12-01T10:00:00.000Z");

interface Delivery {
  key: string;
  input: AnswerInput;
  settle: (outcome: DeliveryOutcome) => void;
}

class FakeProducer implements AttentionProducer {
  deliveries: Delivery[] = [];
  failed: Array<{ key: string; channel: AttentionChannel; why: string }> = [];
  released_: Array<{ key: string; why: string }> = [];
  forgotten: string[] = [];
  reconciledKeys: string[] = [];
  verdicts = new Map<string, Held>();
  readonly provider = "fake";
  providers: string[] = [];
  veto: Extract<AnswerOutcome, { ok: false }> | null = null;
  deliver(key: string, input: AnswerInput): Promise<DeliveryOutcome> {
    if (this.veto !== null) return Promise.resolve({ kind: "refused", outcome: this.veto });
    return new Promise((settle) => this.deliveries.push({ key, input, settle }));
  }
  deliveryFailed(key: string, failed: { channel: AttentionChannel; why: string }): void {
    this.failed.push({ key, ...failed });
  }
  answerAt(): "terminal" {
    return "terminal";
  }
  released(key: string, why: "resolved" | "forgotten"): void {
    this.released_.push({ key, why });
  }
  projectForgotten(projectId: string): void {
    this.forgotten.push(projectId);
  }
  settle(key: string): Held | null {
    return this.verdicts.get(key) ?? null;
  }
  reconciled(key: string): void {
    this.reconciledKeys.push(key);
  }
}

let dir: string;
let db: Db;
let events: EventEnvelope[];
let logLines: string[];
let producer: FakeProducer;
let requests: AttentionRequests;
let ids: number;

function input(key: string, extra: Partial<AttentionOpenInput> = {}): AttentionOpenInput {
  return {
    key,
    sessionId: "s1",
    projectId: "prj_1",
    agentId: null,
    kind: "permission",
    toolName: "Edit",
    toolUseId: null,
    channel: "hook",
    match: { promptId: null, inputSha256: null, hostRequestId: null },
    detail: {
      title: null,
      description: null,
      inputText: "x",
      cut: false,
      questions: [],
      suggestions: [],
    },
    stored: { input: {}, suggestions: null },
    source: "hook",
    logFields: { source: "hook" },
    ...extra,
  };
}

function types(): string[] {
  return events.map((e) => e.type);
}

function answer(id: string, extra: Partial<AnswerInput> = {}): Promise<unknown> {
  return requests.answer({ attentionId: id, behavior: "allow", deviceId: null, ...extra });
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "ah-requests-"));
  db = await openStore({ path: join(dir, "hub.db"), backupDir: dir });
  db.prepare(
    "INSERT INTO projects (id, root_path, name, color, created_at, updated_at) VALUES ('prj_1', '/p', 'p', '#46A758', 0, 0)",
  ).run();
  db.prepare(
    "INSERT INTO sessions (session_id, project_id, cwd, origin, state, state_since, activity_kind, activity_since, live, holder, first_seen_at, last_activity_at, updated_at) VALUES ('s1', 'prj_1', '/p', 'hub', 'waiting', 0, 'calling_user', 0, 1, 'host', 0, 0, 0)",
  ).run();
  const bus = new EventBus({ epoch: "ep_test" });
  events = [];
  bus.subscribe((event) => events.push(event));
  logLines = [];
  ids = 0;
  producer = new FakeProducer();
  requests = new AttentionRequests({
    db,
    bus,
    log: createLogger({ dir: null, mirrorToStderr: true, stderr: (line) => logLines.push(line) }),
    roster: { wireIfInRoster: () => null },
    desk: () => true,
    deviceName: () => null,
    now: () => T,
    deliver: (provider, key, input) => {
      producer.providers.push(provider);
      return producer.deliver(key, input);
    },
    newId: () => {
      ids += 1;
      return `att_core${ids}`;
    },
  });
  requests.attach(producer);
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("generic attention store", () => {
  it("a second producer cannot attach", () => {
    expect(() => requests.attach(new FakeProducer())).toThrow();
  });

  it("opens with a core-minted id, announces it and answers through the producer", async () => {
    const id = requests.open(input("k1"));
    expect(id).toBe("att_core1");
    expect(types()).toEqual(["attention.opened"]);
    expect(requests.count("s1")).toBe(1);
    expect(requests.row("k1")?.desk).toBe(true);
    const pending = answer(id);
    expect(requests.claimed("k1")).toBe(true);
    producer.deliveries[0]?.settle({ kind: "ok" });
    expect(await pending).toMatchObject({ ok: true, summary: { state: "answered_in_hub" } });
    expect(types()).toEqual(["attention.opened", "attention.resolved"]);
    expect(producer.released_).toEqual([{ key: "k1", why: "resolved" }]);
    expect(requests.count("s1")).toBe(0);
    expect(requests.get(id)?.detail).toBeNull();
  });

  it("keeps a proposed id", () => {
    expect(requests.open(input("k1", { id: "att_mine" }))).toBe("att_mine");
    expect(ids).toBe(0);
  });

  it("first answer wins: the second waits on the claim, then gets 409", async () => {
    const id = requests.open(input("k1"));
    const first = answer(id);
    const second = answer(id);
    expect(producer.deliveries).toHaveLength(1);
    producer.deliveries[0]?.settle({ kind: "ok" });
    expect(await first).toMatchObject({ ok: true });
    expect(await second).toMatchObject({
      ok: false,
      status: 409,
      code: ErrorCodes.alreadyResolved,
    });
  });

  it("holds a resolution during a claim and applies it when the delivery fails", async () => {
    const id = requests.open(input("k1"));
    const pending = answer(id);
    requests.resolve("k1", { state: "answered_elsewhere", resolvedBy: "elsewhere" });
    expect(requests.count("s1")).toBe(1);
    producer.deliveries[0]?.settle({ kind: "failed", why: "closed" });
    expect(await pending).toMatchObject({ ok: false, status: 409 });
    expect(requests.count("s1")).toBe(0);
    expect(types()).toContain("attention.resolved");
  });

  it("an ack ok wins over a held resolution", async () => {
    const id = requests.open(input("k1"));
    const pending = answer(id);
    requests.resolve("k1", { state: "gone", resolvedBy: "session_end" });
    producer.deliveries[0]?.settle({ kind: "ok" });
    expect(await pending).toMatchObject({ ok: true, summary: { state: "answered_in_hub" } });
  });

  it("a failed delivery with nothing held stays open and tells the producer (502)", async () => {
    const id = requests.open(input("k1"));
    const pending = answer(id);
    producer.deliveries[0]?.settle({ kind: "failed", why: "busy" });
    expect(await pending).toMatchObject({ ok: false, status: 502, code: ErrorCodes.channelFailed });
    expect(producer.failed).toEqual([{ key: "k1", channel: "hook", why: "busy" }]);
    expect(requests.count("s1")).toBe(1);
    requests.setChannel("k1", "none");
    expect(await answer(id)).toMatchObject({
      ok: false,
      status: 422,
      details: { answerAt: "terminal" },
    });
  });

  it("a gone delivery resolves with the producer's resolvedBy", async () => {
    const id = requests.open(input("k1"));
    const pending = answer(id);
    producer.deliveries[0]?.settle({ kind: "gone", code: "not_holding", resolvedBy: "elsewhere" });
    expect(await pending).toMatchObject({
      ok: false,
      status: 409,
      details: { resolvedBy: "elsewhere" },
    });
  });

  it("a refused answer leaves the request open: no delivery failure, claim cleared", async () => {
    const id = requests.open(input("k1"));
    producer.veto = { ok: false, status: 400, code: ErrorCodes.badRequest, message: "no" };
    expect(await answer(id)).toMatchObject({ ok: false, status: 400 });
    expect(producer.providers).toEqual(["fake"]);
    expect(producer.failed).toEqual([]);
    expect(logLines.join("")).not.toContain("attention_channel_failed");
    expect(requests.claimed("k1")).toBe(false);
    expect(requests.count("s1")).toBe(1);
  });

  it("a refusal while a resolution is held applies the held resolution", async () => {
    const id = requests.open(input("k1"));
    const pending = answer(id);
    requests.resolve("k1", { state: "gone", resolvedBy: "session_end" });
    expect(requests.count("s1")).toBe(1);
    producer.deliveries[0]?.settle({
      kind: "refused",
      outcome: { ok: false, status: 400, code: ErrorCodes.badRequest, message: "no" },
    });
    expect(await pending).toMatchObject({ ok: false, status: 400 });
    expect(requests.count("s1")).toBe(0);
    expect(producer.failed).toEqual([]);
    expect(types()).toContain("attention.resolved");
  });

  it("answers about unknown and resolved requests", async () => {
    expect(await answer("att_nope")).toMatchObject({ ok: false, status: 404 });
    const id = requests.open(input("k1"));
    requests.resolve("k1", { state: "gone", resolvedBy: "session_end" });
    expect(await answer(id)).toMatchObject({ ok: false, status: 409 });
  });

  it("resolve and setChannel with an unknown key are no-ops", () => {
    requests.resolve("nope", { state: "gone", resolvedBy: "session_end" });
    requests.setChannel("nope", "none");
    expect(requests.update("nope", { toolUseId: "t" })).toBe(false);
    expect(events).toEqual([]);
  });

  it("update gives the request its tool use id and announces it", () => {
    requests.open(input("k1"));
    expect(requests.update("k1", { toolUseId: "toolu_9" })).toBe(true);
    expect(requests.row("k1")?.toolUseId).toBe("toolu_9");
    expect(types()).toEqual(["attention.opened", "attention.updated"]);
  });

  it("a request its host replays reopens under its earlier id, the key still finds it", () => {
    const match = { promptId: null, inputSha256: null, hostRequestId: "req_1" };
    const id = requests.open(input("k1", { toolUseId: "toolu_1", match }));
    requests.resolve("k1", { state: "gone", resolvedBy: "reconcile" });
    const again = requests.open(input("k2", { toolUseId: "toolu_1", match }));
    expect(again).toBe(id);
    expect(requests.row("k2")?.id).toBe(id);
    expect(requests.count("s1")).toBe(1);
  });

  it("another request of the same tool call never takes over the id a card may still show", async () => {
    const match = (hostRequestId: string | null) => ({
      promptId: null,
      inputSha256: null,
      hostRequestId,
    });
    const first = requests.open(input("k1", { toolUseId: "toolu_1", match: match("req_1") }));
    requests.resolve("k1", { state: "gone", resolvedBy: "interrupt" });
    const second = requests.open(input("k2", { toolUseId: "toolu_1", match: match("req_2") }));
    expect(second).not.toBe(first);
    // It holds the call's id, by which its end is recognised.
    expect(requests.row("k2")?.toolUseId).toBe("toolu_1");
    expect(await answer(first)).toMatchObject({ ok: false, status: 409 });
    expect(producer.deliveries).toHaveLength(0);
    // Also while the earlier one is open, and for a held hook, which has no request id.
    const third = requests.open(input("k3", { toolUseId: "toolu_1", match: match(null) }));
    expect([first, second]).not.toContain(third);
    expect(requests.row("k3")?.toolUseId).toBeNull();
    expect(requests.row("k2")?.id).toBe(second);
    expect(requests.count("s1")).toBe(2);
  });

  it("forgetProject drops requests without events and tells the producer", () => {
    requests.open(input("k1"));
    events.length = 0;
    requests.forgetProject("prj_1");
    expect(events).toEqual([]);
    expect(requests.count("s1")).toBe(0);
    expect(producer.released_).toEqual([{ key: "k1", why: "forgotten" }]);
    expect(producer.forgotten).toEqual(["prj_1"]);
  });

  it("boot reloads silently and reconcile settles by the producer's verdict", () => {
    requests.open(input("k1"));
    requests.open(input("k2"));
    // A new run over the same database.
    const bus = new EventBus({ epoch: "ep_2" });
    const seen: EventEnvelope[] = [];
    bus.subscribe((event) => seen.push(event));
    const next = new AttentionRequests({
      db,
      bus,
      log: createLogger({ dir: null, mirrorToStderr: true, stderr: () => {} }),
      roster: { wireIfInRoster: () => null },
      desk: () => false,
      deviceName: () => null,
      now: () => T,
    });
    const second = new FakeProducer();
    next.attach(second);
    const adopted: string[] = [];
    expect(
      next.boot(({ row }) => {
        adopted.push(row.id);
        return "hook";
      }),
    ).toBe(2);
    expect(adopted).toEqual(["att_core1", "att_core2"]);
    expect(seen).toEqual([]);
    expect(next.isReloaded("att_core1")).toBe(true);
    second.verdicts.set("att_core1", { state: "gone", resolvedBy: "reconcile" });
    next.reconcile("start", "ok");
    expect(next.isReloaded("att_core2")).toBe(false);
    expect(next.count("s1")).toBe(1);
    expect(second.reconciledKeys).toEqual(["att_core2"]);
    expect(seen.map((e) => e.type)).toEqual(["attention.resolved"]);
  });
});

/** FB-49 P12: several producers on one store. */
class OtherProducer extends FakeProducer {
  override readonly provider = "other";
  vetted: string[] = [];
  refuse = false;
  code: string | null = null;
  vet(_row: unknown, _detail: unknown, input: AnswerInput) {
    this.vetted.push(input.attentionId);
    return this.refuse
      ? ({ ok: false, status: 400, code: ErrorCodes.badRequest, message: "no" } as const)
      : null;
  }
  answerAtCode(): string | null {
    return this.code;
  }
}

describe("several producers", () => {
  let other: OtherProducer;
  let port: ReturnType<AttentionRequests["connect"]>;

  beforeEach(() => {
    other = new OtherProducer();
    port = requests.connect(other);
  });

  const portInput = (key: string, extra: Partial<AttentionOpenInput> = {}) => {
    const { provider: _drop, ...rest } = input(key, extra);
    return rest;
  };

  it("refuses a provider connected twice, or the attached one", () => {
    expect(() => requests.connect(new OtherProducer())).toThrow();
    const same = new FakeProducer();
    expect(() => requests.connect(same)).toThrow();
  });

  it("the same key under two providers is two requests, each resolves only its own", () => {
    const mine = requests.open(input("k"));
    const theirs = port.open(portInput("k"));
    expect(mine).not.toBe(theirs);
    expect(requests.count("s1")).toBe(2);
    port.resolve("k", { state: "gone", resolvedBy: "interrupt" });
    expect(requests.row("k")?.id).toBe(mine);
    expect(port.row("k")).toBeUndefined();
    expect(requests.get(theirs)?.summary.state).toBe("gone");
    expect(port.keys()).toEqual([]);
    expect(requests.keys()).toEqual(["k"]);
  });

  it("an answer is delivered through the request's own provider, released to its producer", async () => {
    const theirs = port.open(portInput("k"));
    const pending = answer(theirs);
    expect(producer.providers).toEqual(["other"]);
    expect(other.deliveries).toHaveLength(0); // delivery goes through the store's `deliver`
    producer.deliveries[0]?.settle({ kind: "ok" });
    await pending;
    expect(other.released_).toEqual([{ key: "k", why: "resolved" }]);
    expect(producer.released_).toEqual([]);
  });

  it("vet refuses before the claim: nothing delivered, the request stays open", async () => {
    other.refuse = true;
    const id = port.open(portInput("k"));
    expect(await answer(id)).toMatchObject({ ok: false, status: 400 });
    expect(other.vetted).toEqual([id]);
    expect(producer.deliveries).toHaveLength(0);
    expect(port.claimed("k")).toBe(false);
    expect(requests.count("s1")).toBe(1);
  });

  it("the summary carries the producer's answerAtCode while the request cannot be answered", () => {
    other.code = "in_app";
    const id = port.open(portInput("k", { channel: "none" }));
    expect(requests.get(id)?.summary).toMatchObject({ answerAtCode: "in_app" });
    const mine = requests.open(input("m", { channel: "none" }));
    expect(requests.get(mine)?.summary.answerAtCode).toBeUndefined();
  });

  it("opens a resolved row again under its own id with reopenId", () => {
    const id = port.open(portInput("k", { toolUseId: "tu1" }));
    port.resolve("k", { state: "gone", resolvedBy: "session_end" });
    const row = requests.get(id)?.summary;
    expect(row?.state).toBe("gone");
    const again = port.open(portInput("k", { toolUseId: "tu1", reopenId: id }));
    expect(again).toBe(id);
    expect(requests.get(id)?.summary.state).toBe("open");
  });

  it("a tool-use id another open request of the session holds is stored as null", () => {
    const first = port.open(portInput("k1", { toolUseId: "tu1" }));
    const second = port.open(portInput("k2", { toolUseId: "tu1" }));
    expect(second).not.toBe(first);
    const stored = db
      .prepare("SELECT id, tool_use_id FROM attention_requests ORDER BY opened_at, rowid")
      .all();
    expect(stored).toEqual([
      { id: first, tool_use_id: "tu1" },
      { id: second, tool_use_id: null },
    ]);
  });

  it("forgetting a project reaches every producer", () => {
    requests.forgetProject("prj_1");
    expect(other.forgotten).toEqual(["prj_1"]);
    expect(producer.forgotten).toEqual(["prj_1"]);
  });
});
