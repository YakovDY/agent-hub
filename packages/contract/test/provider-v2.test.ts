/** FB-49 P1: provider API v2 schemas and `defineProvider()`. */
import { describe, expect, it } from "vitest";
import { UsageSnapshot } from "../src/index.ts";
import {
  type CoreToPlugin,
  defineProvider,
  EventSchemas,
  HelloMessage,
  Manifest,
  NoteSchemas,
  OP_TIMEOUT_MS,
  OpMessage,
  OpSchemas,
  type PluginToCore,
  PROVIDER_API,
  ProviderError,
  ResultMessage,
} from "../src/provider/v2.ts";
import {
  fullManifest,
  minimalManifest,
  sessionContext,
  usageSnapshot,
} from "./fixtures/provider-v2.ts";

const T = "2026-12-15T10:00:00.000Z";
const roundTrip = <V>(value: V): V => JSON.parse(JSON.stringify(value)) as V;

describe("manifest", () => {
  it("accepts a Claude-like and a minimal manifest unchanged", () => {
    expect(Manifest.parse(fullManifest)).toEqual(fullManifest);
    expect(Manifest.parse(minimalManifest)).toEqual(minimalManifest);
    expect(roundTrip(fullManifest)).toEqual(fullManifest);
  });

  it("rejects a bad id, 17 markers, a long text and a missing api", () => {
    expect(Manifest.safeParse({ ...minimalManifest, id: "Claude" }).success).toBe(false);
    const markers = Array.from({ length: 17 }, (_, i) => `m${i}`);
    expect(Manifest.safeParse({ ...minimalManifest, projectMarkers: markers }).success).toBe(false);
    expect(
      Manifest.safeParse({ ...minimalManifest, texts: { a: { en: "x".repeat(161) } } }).success,
    ).toBe(false);
    const { api: _api, ...noApi } = minimalManifest;
    expect(Manifest.safeParse(noApi).success).toBe(false);
  });

  it("parses a future api for negotiation but not an inverted range", () => {
    expect(Manifest.safeParse({ ...minimalManifest, api: 3 }).success).toBe(true);
    expect(Manifest.safeParse({ ...minimalManifest, api: { min: 2, max: 1 } }).success).toBe(false);
  });

  it("rejects capabilities without sessions: true", () => {
    expect(Manifest.safeParse({ ...minimalManifest, capabilities: {} }).success).toBe(false);
  });
});

describe("events", () => {
  it("keeps absent distinct from null in a partial upsert", () => {
    const upsert = EventSchemas["session.upsert"].parse({ sessionId: "s1", title: null });
    expect(upsert).toEqual({ sessionId: "s1", title: null });
    expect("state" in upsert).toBe(false);
  });

  it("parses a full upsert with context", () => {
    const data = {
      sessionId: "s1",
      cwd: "/tmp/p",
      state: "working",
      activity: { kind: "writing", tool: "Edit" },
      context: sessionContext,
    };
    expect(EventSchemas["session.upsert"].parse(data)).toEqual(data);
  });

  it("parses attention, subagent, notice and storage events", () => {
    expect(
      EventSchemas["attention.open"].parse({
        key: "k1",
        sessionId: "s1",
        kind: "permission",
        toolName: "Bash",
        answerable: true,
        detail: { inputText: "ls", suggestions: [], questions: [] },
      }).key,
    ).toBe("k1");
    expect(
      EventSchemas["subagent.sign"].parse({ sessionId: "s1", agentId: "a", kind: "cpu", at: T })
        .kind,
    ).toBe("cpu");
    expect(EventSchemas.notice.parse({ code: "no_hooks", tone: "warn", active: true }).active).toBe(
      true,
    );
    expect(EventSchemas["storage.put"].parse({ key: "k", value: { a: 1 } }).key).toBe("k");
    expect(EventSchemas["usage.updated"].parse(usageSnapshot)).toEqual(usageSnapshot);
  });

  it("rejects an upsert with a bad session id", () => {
    expect(EventSchemas["session.upsert"].safeParse({ sessionId: "a b" }).success).toBe(false);
  });
});

describe("usage limits", () => {
  it("rejects 7 sections, 13 rows and a label over 12 chars", () => {
    const section = { rows: [] };
    const panel = { title: "t", sections: Array.from({ length: 7 }, () => section) };
    expect(UsageSnapshot.safeParse({ ...usageSnapshot, panel }).success).toBe(false);
    const rows = Array.from({ length: 13 }, () => ({ kind: "note" as const, text: "n" }));
    expect(
      UsageSnapshot.safeParse({ ...usageSnapshot, panel: { title: "t", sections: [{ rows }] } })
        .success,
    ).toBe(false);
    expect(
      UsageSnapshot.safeParse({
        ...usageSnapshot,
        indicator: { valuePct: 5, label: "x".repeat(13), tone: "ok" },
      }).success,
    ).toBe(false);
  });

  it("accepts an account-only snapshot without an indicator", () => {
    const { indicator: _indicator, ...accountOnly } = usageSnapshot;
    expect(UsageSnapshot.safeParse(accountOnly).success).toBe(true);
  });

  it("rejects a percentage outside 0..100", () => {
    expect(
      UsageSnapshot.safeParse({
        ...usageSnapshot,
        indicator: { valuePct: 101, tone: "ok" },
      }).success,
    ).toBe(false);
  });
});

describe("ops, notes and envelope", () => {
  it("has a schema and a timeout entry for every timed op", () => {
    for (const op of Object.keys(OP_TIMEOUT_MS)) expect(op in OpSchemas).toBe(true);
    expect(PROVIDER_API).toEqual({ min: 1, max: 2 });
  });

  it("parses op args and values", () => {
    expect(
      OpSchemas["session.launch"].args.parse({
        projectRoot: "/tmp/p",
        prompt: "hi",
        attachments: [],
        options: { permissions: "plan" },
      }).options,
    ).toEqual({ permissions: "plan" });
    expect(OpSchemas["commands.list"].args.safeParse({ sessionId: "s1" }).success).toBe(true);
    expect(OpSchemas["commands.list"].args.safeParse({ projectRoot: "/p" }).success).toBe(true);
    expect(OpSchemas["usage.refresh"].value.parse(null)).toBeNull();
    expect(OpSchemas["session.contextDetail"].value.parse(null)).toBeNull();
    expect(
      OpSchemas["launch.describe"].value.parse({ available: true, options: [] }).available,
    ).toBe(true);
    expect(NoteSchemas["projects.set"].parse({ projects: [] }).projects).toEqual([]);
  });

  it("validates envelope messages", () => {
    expect(OpMessage.safeParse({ t: "op", id: 1, op: "diagnose", args: {} }).success).toBe(true);
    expect(HelloMessage.safeParse({ t: "hello", manifest: minimalManifest }).success).toBe(true);
    expect(ResultMessage.safeParse({ t: "result", id: 1, ok: true }).success).toBe(true);
    expect(ResultMessage.safeParse({ t: "result", id: 1, ok: false, code: "busy" }).success).toBe(
      true,
    );
    expect(ResultMessage.safeParse({ t: "result", id: 1, ok: false }).success).toBe(false);
  });
});

function connect(
  def: Parameters<typeof defineProvider>[0],
  opts: { failFirstResult?: boolean } = {},
) {
  const sent: PluginToCore[] = [];
  let failNext = opts.failFirstResult ?? false;
  let handler: (message: CoreToPlugin) => void = () => {};
  defineProvider(def).connect({
    send: (message) => {
      expect(roundTrip(message)).toStrictEqual(message);
      if (failNext && message.t === "result") {
        failNext = false;
        throw new Error("not serialisable");
      }
      sent.push(message);
    },
    onMessage: (h) => {
      handler = h;
    },
  });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
  return { sent, send: (m: CoreToPlugin) => handler(roundTrip(m)), settle };
}

describe("defineProvider", () => {
  it("sends hello on connect", () => {
    const { sent } = connect({ manifest: minimalManifest });
    expect(sent).toEqual([{ t: "hello", manifest: minimalManifest }]);
  });

  it("dispatches an op and returns its value", async () => {
    const { sent, send, settle } = connect({
      manifest: minimalManifest,
      ops: { reconcile: async () => ({ poll: "ok" }) },
    });
    send({ t: "op", id: 7, op: "reconcile", args: { trigger: "start", budgetMs: 5000 } });
    await settle();
    expect(sent[1]).toEqual({ t: "result", id: 7, ok: true, value: { poll: "ok" } });
  });

  it("answers unknown_op for an op without a handler", async () => {
    const { sent, send, settle } = connect({ manifest: minimalManifest });
    send({ t: "op", id: 1, op: "x.y", args: {} });
    await settle();
    expect(sent[1]).toEqual({ t: "result", id: 1, ok: false, code: "unknown_op" });
  });

  it("answers unknown_op for names on Object.prototype", async () => {
    const { sent, send, settle } = connect({ manifest: minimalManifest });
    send({ t: "op", id: 1, op: "constructor", args: {} });
    await settle();
    expect(sent[1]).toEqual({ t: "result", id: 1, ok: false, code: "unknown_op" });
  });

  it("falls back to an internal result when sending the first result throws", async () => {
    const { sent, send, settle } = connect(
      { manifest: minimalManifest, ops: { diagnose: () => ({ checks: [] }) } },
      { failFirstResult: true },
    );
    send({ t: "op", id: 3, op: "diagnose", args: {} });
    await settle();
    expect(sent[1]).toEqual({ t: "result", id: 3, ok: false, code: "internal" });
  });

  it("maps ProviderError to its code and other throws to internal", async () => {
    const { sent, send, settle } = connect({
      manifest: minimalManifest,
      ops: {
        "session.stop": () => {
          throw new ProviderError("busy", "turn running", {
            details: { reason: "turn_running" },
            retryable: true,
          });
        },
        diagnose: () => {
          throw new Error("secret detail");
        },
      },
    });
    send({ t: "op", id: 1, op: "session.stop", args: { sessionId: "s", interrupt: true } });
    send({ t: "op", id: 2, op: "diagnose", args: {} });
    await settle();
    expect(sent[1]).toEqual({
      t: "result",
      id: 1,
      ok: false,
      code: "busy",
      message: "turn running",
      details: { reason: "turn_running" },
      retryable: true,
    });
    expect(sent[2]).toEqual({ t: "result", id: 2, ok: false, code: "internal" });
  });

  it("dispatches notes and sends ctx.emit as an event", async () => {
    const forgotten: string[] = [];
    const { sent, send, settle } = connect({
      manifest: minimalManifest,
      notes: {
        "session.forget": (args, ctx) => {
          forgotten.push(args.sessionId);
          ctx.emit("session.ended", { sessionId: args.sessionId, state: "ended" });
        },
      },
    });
    send({ t: "note", op: "session.forget", args: { sessionId: "s1" } });
    await settle();
    expect(forgotten).toEqual(["s1"]);
    expect(sent[1]).toEqual({
      t: "event",
      ev: "session.ended",
      data: { sessionId: "s1", state: "ended" },
    });
  });
});

describe("P4b-1 additions", () => {
  const upsert = { sessionId: "s1", cwd: "/w/a", state: "working" } as const;

  it("accepts the extra upsert fields and the memory-only display, nullable ones clearable", () => {
    const data = {
      ...upsert,
      at: T,
      stateSince: T,
      activitySince: T,
      lastActivityAt: T,
      lastTurnEndAt: null,
      alert: "turn_error",
      alertAt: T,
      kind: "background",
      backgroundId: null,
      backgroundState: "running",
      prompted: false,
      removed: true,
      display: {
        title: "T",
        state: "waiting",
        waitingFor: null,
        stateSince: T,
        activity: { kind: "idle", tool: null, since: T },
      },
    };
    expect(roundTrip(EventSchemas["session.upsert"].parse(data))).toEqual(data);
    expect(EventSchemas["session.upsert"].parse({ ...upsert, display: null }).display).toBeNull();
    expect(EventSchemas["session.upsert"].safeParse({ ...upsert, at: "now" }).success).toBe(false);
  });

  it("session.batch takes upserts and ended items, at most 500", () => {
    const batch = {
      origin: { source: "hook:Stop", at: T, settle: true },
      items: [{ upsert }, { ended: { sessionId: "s2", state: "asleep" } }],
    };
    expect(roundTrip(EventSchemas["session.batch"].parse(batch))).toEqual(batch);
    const many = Array.from({ length: 501 }, () => ({ upsert }));
    expect(EventSchemas["session.batch"].safeParse({ items: many }).success).toBe(false);
    expect(EventSchemas["session.batch"].safeParse({ items: many.slice(1) }).success).toBe(true);
    expect(EventSchemas["session.batch"].safeParse({ items: [{ upsert: {} }] }).success).toBe(
      false,
    );
    expect(
      EventSchemas["session.batch"].safeParse({
        origin: { source: "x".repeat(65), at: T },
        items: [],
      }).success,
    ).toBe(false);
  });

  it("sessions.seed carries stored sessions with a done flag", () => {
    const row = {
      sessionId: "s1",
      cwd: "/w/a",
      title: null,
      origin: "cli",
      kind: null,
      state: "asleep",
      stateSince: T,
      waitingFor: null,
      live: false,
      pid: null,
      holder: "none",
      endReason: null,
      startedAt: null,
      lastActivityAt: T,
      lastTurnEndAt: null,
      alert: null,
      alertAt: null,
      backgroundId: null,
      backgroundState: null,
      prompted: null,
      firstSeenAt: T,
    };
    const seed = { sessions: [row], done: true };
    expect(roundTrip(NoteSchemas["sessions.seed"].parse(seed))).toEqual(seed);
    expect(NoteSchemas["sessions.seed"].parse({ sessions: [], done: true }).done).toBe(true);
  });

  it("sessions.resend names 1 to 500 own session ids", () => {
    const note = NoteSchemas["sessions.resend"];
    expect(note.parse({ sessionIds: ["a", "b"] })).toEqual({ sessionIds: ["a", "b"] });
    expect(note.safeParse({ sessionIds: [] }).success).toBe(false);
    expect(note.safeParse({ sessionIds: ["bad id"] }).success).toBe(false);
    expect(
      note.safeParse({ sessionIds: Array.from({ length: 501 }, (_, i) => `s${i}`) }).success,
    ).toBe(false);
  });
});

describe("bounds of the attention, subagent and turn events (FB-49 P12)", () => {
  const open = {
    key: "k1",
    sessionId: "s1",
    kind: "permission",
    toolName: "Bash",
    answerable: true,
    detail: { inputText: "ls", suggestions: [], questions: [] },
  };
  const ok = (name: keyof typeof EventSchemas, data: unknown) =>
    EventSchemas[name].safeParse(data).success;

  it("bounds keys, tool names and agent types", () => {
    expect(ok("attention.open", { ...open, key: "k".repeat(200) })).toBe(true);
    expect(ok("attention.open", { ...open, key: "k".repeat(201) })).toBe(false);
    expect(ok("attention.open", { ...open, key: "" })).toBe(false);
    expect(ok("attention.open", { ...open, toolName: "t".repeat(257) })).toBe(false);
    // FB-49 P13: `rev` is optional, short and opaque.
    expect(ok("attention.open", { ...open, rev: "r1" })).toBe(true);
    expect(ok("attention.open", { ...open, rev: "r".repeat(64) })).toBe(true);
    expect(ok("attention.open", { ...open, rev: "r".repeat(65) })).toBe(false);
    expect(ok("attention.open", { ...open, rev: "" })).toBe(false);
    expect(ok("attention.update", { key: "k".repeat(201) })).toBe(false);
    expect(ok("attention.resolved", { key: "k".repeat(201), by: "gone" })).toBe(false);
    const up = { sessionId: "s1", agentId: "a", state: "running" };
    expect(ok("subagent.upsert", { ...up, agentType: "t".repeat(129) })).toBe(false);
    expect(ok("subagent.upsert", { ...up, openTool: "t".repeat(257) })).toBe(false);
    expect(ok("subagent.upsert", { ...up, agentId: "a".repeat(201) })).toBe(false);
    expect(
      ok("subagent.sign", { sessionId: "s1", agentId: "a".repeat(201), kind: "event", at: T }),
    ).toBe(false);
  });

  it("bounds suggestions and questions", () => {
    const suggestion = { suggestionId: "s", label: "l", scope: "rules", subject: null };
    const withSuggestions = (n: number) => ({
      ...open,
      detail: { ...open.detail, suggestions: Array.from({ length: n }, () => suggestion) },
    });
    expect(ok("attention.open", withSuggestions(20))).toBe(true);
    expect(ok("attention.open", withSuggestions(21))).toBe(false);
    expect(
      ok("attention.open", {
        ...open,
        detail: { ...open.detail, suggestions: [{ ...suggestion, label: "l".repeat(4001) }] },
      }),
    ).toBe(false);
    const question = { question: "q", header: null, multiSelect: false, options: [] };
    const withQuestions = (n: number) => ({
      ...open,
      kind: "question",
      detail: { ...open.detail, questions: Array.from({ length: n }, () => question) },
    });
    expect(ok("attention.open", withQuestions(10))).toBe(true);
    expect(ok("attention.open", withQuestions(11))).toBe(false);
    const option = { label: "o", description: null };
    expect(
      ok("attention.open", {
        ...open,
        detail: {
          ...open.detail,
          questions: [{ ...question, options: Array.from({ length: 21 }, () => option) }],
        },
      }),
    ).toBe(false);
  });

  it("takes a prompt hash as 64 lower-case hex only", () => {
    const hash = "a".repeat(64);
    expect(ok("turn.started", { sessionId: "s1", at: T, promptHash: hash })).toBe(true);
    expect(ok("turn.started", { sessionId: "s1", at: T, promptHash: "A".repeat(64) })).toBe(false);
    expect(ok("turn.ended", { sessionId: "s1", at: T, promptHash: "abc" })).toBe(false);
  });
});
