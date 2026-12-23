/**
 * P4b-2b: the `session.batch` events `ClaudeSessions` emits: first items are complete, later ones
 * carry only what changed, nothing changed emits nothing, big signals are split under the contract
 * limits, a boot load carries its corrections, removal times are exact; and the plugin-decided
 * `removed`, the lazy prune, `forgetProject` and the oversized-item guard.
 */
import { toTime } from "@agent-hub/contract";
import { EventSchemas, PROVIDER_V2_LIMITS } from "@agent-hub/contract/provider/v2";
import { Membership } from "@agent-hub/core/internal/domain/membership";
import { storedOwnSession } from "@agent-hub/core/internal/providers/runtime/seed";
import type { SessionRecord } from "@agent-hub/core/internal/store/sessions";
import { afterEach, describe, expect, it, vi } from "vitest";
import { claudeRoster } from "../../core/test/support/claude-roster.ts";
import type { AgentRow } from "./agents-poller/row.ts";
import { BatchEmitter, type BatchMemory, persistedOf, type SessionBatchData } from "./batch.ts";
import { ClaudeSessions } from "./sessions.ts";

const T0 = Date.parse("2026-12-01T10:00:00.000Z");
const S1 = "11111111-1111-4111-8111-111111111111";
const S2 = "22222222-2222-4222-8222-222222222222";
const HOUR = 3_600_000;

let alive = true;
const options = () => ({
  roots: () => [{ projectId: "prj_A", rootPath: "/w/a" }],
  isAlive: () => alive,
  hookGraceMs: 1000,
  rosterWindowMs: 48 * HOUR,
  historyMs: 90 * 24 * HOUR,
  membership: new Membership({ realpath: (path: string) => path }),
});

const row = (extra: Partial<AgentRow> = {}): AgentRow =>
  ({
    cwd: "/w/a",
    kind: "interactive",
    startedAt: T0 - 60_000,
    pid: 4242,
    sessionId: S1,
    status: "idle",
    ...extra,
  }) as AgentRow;

const poll = (at: number, rows: AgentRow[]) => ({
  kind: "poll" as const,
  rows,
  startedAt: { wall: at, mono: at },
  endedAt: { wall: at + 100, mono: at + 100 },
  previousStartedAt: null,
});

function shadowed() {
  const batches: SessionBatchData[] = [];
  const sessions = new ClaudeSessions({
    ...options(),
    emit: (batch) => {
      batches.push(batch);
      return undefined;
    },
  });
  return { batches, sessions };
}

const memory = (): BatchMemory => ({
  steer: {
    message: false,
    interrupt: false,
    continue: false,
    stop: false,
    reason: "watch_only",
  },
  toolErrorAt: null,
  backgroundTasks: [],
  warning: null,
  display: { title: null },
  model: null,
  effort: null,
});

/** A stored record to feed the emitter directly (taken from a real session). */
function recordOf(id: string, extra: Partial<SessionRecord> = {}): SessionRecord {
  const { sessions } = shadowed();
  sessions.apply(poll(T0, [row({ sessionId: id })]));
  const entry = sessions.entry(id);
  if (!entry) throw new Error("no entry");
  return { ...entry.record, ...extra };
}

afterEach(() => {
  alive = true;
  vi.restoreAllMocks();
});

describe("session batches", () => {
  it("sends every projected and memory field on a session's first item", () => {
    const { batches, sessions } = shadowed();
    sessions.apply(poll(T0, [row()]));
    expect(batches).toHaveLength(1);
    const [item] = batches[0]?.items ?? [];
    const upsert = item && "upsert" in item ? item.upsert : null;
    expect(upsert).not.toBeNull();
    expect(Object.keys(upsert ?? {}).sort()).toEqual(
      [
        "sessionId",
        "cwd",
        "state",
        "waitingFor",
        "activity",
        "stateSince",
        "activitySince",
        "lastActivityAt",
        "lastTurnEndAt",
        "prompted",
        "live",
        "model",
        "effort",
        "permissionMode",
        "title",
        "pid",
        "origin",
        "holder",
        "endReason",
        "startedAt",
        "alert",
        "alertAt",
        "lastHookAt",
        "kind",
        "backgroundId",
        "backgroundState",
        "steer",
        "toolErrorAt",
        "backgroundTasks",
        "warning",
        "display",
        "at",
      ].sort(),
    );
    expect(upsert?.toolErrorAt).toBeNull();
    expect(batches[0]?.origin).toEqual({
      source: "poll",
      at: new Date(T0).toISOString(),
      settle: true,
    });
  });

  it("sends only the changed fields later, the state group whole", () => {
    const emitted: SessionBatchData[] = [];
    const emitter = new BatchEmitter((batch) => {
      emitted.push(batch);
      return undefined;
    });
    const record = recordOf(S1);
    const origin = { source: "poll", at: new Date(T0).toISOString() };
    const at = { wall: T0, mono: 0 };
    emitter.emit([{ record, memory: memory() }], origin, at);
    Object.assign(record, { pid: 99, kind: "background" });
    emitter.emit([{ record, memory: memory() }], origin, at);
    const second = emitted[1]?.items[0];
    expect(second && "upsert" in second ? Object.keys(second.upsert).sort() : []).toEqual([
      "kind",
      "pid",
      "sessionId",
    ]);
    Object.assign(record, { state: "working", activityKind: "thinking" });
    emitter.emit([{ record, memory: memory() }], origin, at);
    const third = emitted[2]?.items[0];
    const keys = third && "upsert" in third ? Object.keys(third.upsert) : [];
    expect(keys).toEqual(
      expect.arrayContaining(["state", "waitingFor", "activity", "stateSince", "live"]),
    );
    expect(keys).not.toContain("pid");
  });

  it("emits nothing when a signal changes nothing", () => {
    const { batches, sessions } = shadowed();
    sessions.apply(poll(T0, [row()]));
    expect(batches).toHaveLength(1);
    sessions.apply(poll(T0 + 1000, [row()]));
    expect(batches).toHaveLength(1);
  });

  it("splits a big signal at 500 items and at the byte limit", () => {
    const emitted: SessionBatchData[] = [];
    const emitter = new BatchEmitter((batch) => {
      emitted.push(batch);
      return undefined;
    });
    const origin = { source: "poll", at: new Date(T0).toISOString() };
    const at = { wall: T0, mono: 0 };
    const base = recordOf(S1);
    const many = Array.from({ length: 1200 }, (_, i) => ({
      record: { ...base, sessionId: `s-${i}` },
      memory: memory(),
    }));
    // First items are complete (~700 bytes): the byte limit cuts before 500 items.
    emitter.emit(many, origin, at);
    expect(emitted.flatMap((batch) => batch.items)).toHaveLength(1200);
    for (const batch of emitted) {
      EventSchemas["session.batch"].parse(batch);
      expect(batch.items.length).toBeLessThanOrEqual(PROVIDER_V2_LIMITS.batchItems);
      expect(Buffer.byteLength(JSON.stringify(batch))).toBeLessThanOrEqual(
        PROVIDER_V2_LIMITS.eventBytes,
      );
    }
    expect(emitted.length).toBeGreaterThan(1);
    // Small diff items are cut by the item count.
    emitted.length = 0;
    for (const { record } of many) record.pid = 7;
    emitter.emit(many, origin, at);
    expect(emitted.map((batch) => batch.items.length)).toEqual([500, 500, 200]);
    const big = [0, 1, 2].map((i) => ({
      record: { ...base, sessionId: `b-${i}`, title: "x".repeat(120 * 1024) },
      memory: memory(),
    }));
    emitted.length = 0;
    emitter.emit(big, origin, at);
    expect(emitted.length).toBe(2);
    for (const batch of emitted) {
      EventSchemas["session.batch"].parse(batch);
      expect(Buffer.byteLength(JSON.stringify(batch))).toBeLessThanOrEqual(
        PROVIDER_V2_LIMITS.eventBytes,
      );
    }
    expect(emitted.flatMap((batch) => batch.items)).toHaveLength(3);
  });

  it("treats a recreated session (a new record object) as first-seen again", () => {
    const emitted: SessionBatchData[] = [];
    const emitter = new BatchEmitter((batch) => {
      emitted.push(batch);
      return undefined;
    });
    const origin = { source: "poll", at: new Date(T0).toISOString() };
    const at = { wall: T0, mono: 0 };
    const record = recordOf(S1);
    emitter.emit([{ record, memory: memory() }], origin, at);
    emitter.emit([{ record: { ...record }, memory: memory() }], origin, at);
    const item = emitted[1]?.items[0];
    const upsert = item && "upsert" in item ? item.upsert : null;
    expect(upsert?.cwd).toBe(record.cwd);
    expect(upsert?.at).toBe(new Date(record.firstSeenAt).toISOString());
  });

  it("carries the holder correction and every session's memory in the load batch", () => {
    const { batches, sessions } = shadowed();
    const a = recordOf(S1, { holder: "host", live: true });
    const b = recordOf(S2, { sessionId: S2, state: "asleep", live: false });
    sessions.load(
      [a, b].map((record) => storedOwnSession(record, record.sessionId)),
      T0 + 10,
    );
    expect(batches).toHaveLength(1);
    expect(batches[0]?.origin?.source).toBe("load");
    const items = batches[0]?.items.map((item) => ("upsert" in item ? item.upsert : null));
    expect(items?.map((item) => item?.sessionId).sort()).toEqual([S1, S2].sort());
    const held = items?.find((item) => item?.sessionId === S1);
    expect(held?.holder).toBe("none");
    expect(held?.steer).toBeDefined();
    expect(held).not.toHaveProperty("cwd");
  });

  it("sends the removal time through `at`, exactly", () => {
    const emitted: SessionBatchData[] = [];
    const emitter = new BatchEmitter((batch) => {
      emitted.push(batch);
      return undefined;
    });
    const origin = { source: "poll", at: new Date(T0).toISOString() };
    const at = { wall: T0 + 5000, mono: 0 };
    const record = recordOf(S1, { live: false, state: "asleep" });
    emitter.emit([{ record, memory: memory() }], origin, at);
    record.removedAt = T0 + 1234;
    emitter.emit([{ record, memory: memory() }], origin, at);
    const item = emitted[1]?.items[0];
    expect(item && "upsert" in item ? item.upsert.at : null).toBe(
      new Date(T0 + 1234).toISOString(),
    );
    expect(item && "upsert" in item ? item.upsert.removed : null).toBe(true);
    expect(persistedOf({ ...record, removedAt: 1 }).removed).toBe(true);
  });

  it("through the harness a session that goes gone stays asleep, no ended item", () => {
    const { batches, sessions } = shadowed();
    sessions.apply(poll(T0, [row({ pid: 77 })]));
    sessions.apply(poll(T0 + 1000, [])); // missed once
    sessions.apply(poll(T0 + 2000, [])); // X1: gone
    expect(sessions.entry(S1)?.record.live).toBe(false);
    const items = batches.flatMap((batch) => batch.items);
    expect(items.every((item) => "upsert" in item)).toBe(true);
    const last = items.at(-1);
    expect(last && "upsert" in last ? last.upsert : null).toMatchObject({
      state: "asleep",
      live: false,
    });
  });

  it("endDeadPlugin goes out as an upsert with state asleep or ended", () => {
    const { batches, sessions } = shadowed();
    sessions.apply(poll(T0, [row({ pid: 77 })]));
    const held = sessions.entry(S1);
    if (held) held.record.holder = "plugin";
    batches.length = 0;
    alive = false;
    sessions.endDeadPlugin(S1, 77, T0 + 5000);
    const item = batches[0]?.items[0];
    expect(item && "upsert" in item ? item.upsert : null).toMatchObject({ live: false });
    expect(batches[0]?.origin).toMatchObject({ settle: true, sampled: false });
  });

  it("an item over the event limit is dropped and logged, not advanced", () => {
    const warn = vi.fn();
    const emitted: SessionBatchData[] = [];
    const emitter = new BatchEmitter(
      (batch) => {
        emitted.push(batch);
        return undefined;
      },
      { warn } as never,
    );
    const origin = { source: "poll", at: new Date(T0).toISOString() };
    const at = { wall: T0, mono: 0 };
    const record = recordOf(S1, { title: "x".repeat(PROVIDER_V2_LIMITS.eventBytes + 10) });
    emitter.emit([{ record, memory: memory() }], origin, at);
    expect(emitted).toHaveLength(0);
    expect(warn).toHaveBeenCalledWith("session_item_too_large", { sessionId: S1 });
    record.title = "ok";
    emitter.emit([{ record, memory: memory() }], origin, at);
    const upsert = emitted[0]?.items[0];
    expect(upsert && "upsert" in upsert ? upsert.upsert.cwd : null).toBe(record.cwd);
  });
});

describe("batches against the core roster", () => {
  const harness = () => {
    const roster = claudeRoster(options());
    roster.load([], T0);
    return roster;
  };
  const hook = (event: string, at: number, extra: Record<string, unknown> = {}) => {
    const meta = { hook_event_name: event, session_id: S1, cwd: "/w/a", ...extra };
    return {
      kind: "hook" as const,
      event,
      meta,
      fields: Object.keys(meta),
      pid: 4242,
      at: { wall: at, mono: at },
    } as never;
  };

  it("a user's removal is not undone by a later idle hook", () => {
    const roster = harness();
    roster.apply(poll(T0, [row()]));
    roster.remove(S1, T0 + 1000);
    expect(roster.store.entry(S1)?.record.removedAt).toBe(T0 + 1000);
    roster.apply(hook("Notification", T0 + 2000, { notification_type: "idle_prompt" }));
    expect(roster.store.entry(S1)?.record.removedAt).toBe(T0 + 1000);
  });

  it("a plugin revive clears the user's removal (removed: false)", () => {
    const roster = harness();
    roster.apply(poll(T0, [row({ status: "idle" })]));
    roster.apply(poll(T0 + 1000, [])); // missed
    roster.apply(poll(T0 + 2000, [])); // gone
    roster.remove(S1, T0 + 3000);
    expect(roster.store.entry(S1)?.record.removedAt).not.toBeNull();
    roster.apply(poll(T0 + 4000, [row({ pid: 5555, status: "busy", startedAt: T0 + 3500 })]));
    expect(roster.store.entry(S1)?.record).toMatchObject({ removedAt: null, live: true });
  });

  it("a ghost drop keeps an earlier user removal time", () => {
    const roster = harness();
    roster.apply(hook("SessionStart", T0, { source: "startup" }));
    roster.remove(S1, T0 + 1000);
    roster.apply(hook("SessionEnd", T0 + 5000, { reason: "other" }));
    expect(roster.store.entry(S1)?.record.removedAt).toBe(T0 + 1000);
  });

  it("a session the core pruned is re-created by the next hook with its cwd", () => {
    const { batches, sessions } = shadowed();
    sessions.apply(hook("SessionStart", T0, { source: "startup" }));
    sessions.apply(hook("SessionEnd", T0 + 1000, { reason: "other" }));
    batches.length = 0;
    const later = T0 + 91 * 24 * HOUR;
    sessions.apply(hook("SessionStart", later, { source: "startup" }));
    const item = batches[0]?.items[0];
    expect(item && "upsert" in item ? item.upsert.cwd : null).toBe("/w/a");
  });

  it("forgetProject drops the project's sessions from the plugin store", () => {
    const { sessions } = shadowed();
    sessions.apply(poll(T0, [row()]));
    expect(sessions.entry(S1)).toBeDefined();
    sessions.forgetProject(["prj_B"]);
    expect(sessions.entry(S1)).toBeUndefined();
  });

  const ready = (at: number, extra: Record<string, unknown> = {}) =>
    ({
      kind: "host",
      sessionId: S1,
      frame: {
        t: "ready",
        v: 1,
        hostVersion: "0.1.0",
        sessionId: S1,
        pid: 900,
        claudePid: 4242,
        projectRoot: "/w/a",
        cwd: "/w/a",
        origin: "continue",
        startedAt: new Date(T0).toISOString(),
        state: "idle",
        waitingFor: null,
        permissionMode: null,
        model: null,
        pending: [],
        lastTurn: null,
        ...extra,
      },
      at: { wall: at, mono: at },
    }) as never;
  const removedSent = (batches: SessionBatchData[]) =>
    batches.flatMap((batch) =>
      batch.items.flatMap((item) =>
        "upsert" in item && item.upsert.removed !== undefined ? [item.upsert.removed] : [],
      ),
    );

  it("FB-88: a kept removal sends no `removed`, a cleared one sends false exactly once", () => {
    const stored = recordOf(S1, { removedAt: T0 - 1000, live: true, lastHookAt: T0 - 5000 });
    const kept = shadowed();
    kept.sessions.load([storedOwnSession(stored, S1)], T0);
    kept.sessions.apply(ready(T0 + 10)); // an idle relink
    kept.sessions.apply(poll(T0 + 1000, [row()]));
    kept.sessions.apply(hook("SessionStart", T0 + 2000, { source: "resume" }));
    expect(removedSent(kept.batches)).toEqual([]);

    const cleared = shadowed();
    cleared.sessions.load([storedOwnSession(stored, S1)], T0);
    cleared.sessions.expectHost(S1, { title: null, projectId: "prj_A" });
    cleared.sessions.apply(ready(T0 + 10));
    cleared.sessions.apply(ready(T0 + 20));
    cleared.sessions.apply(poll(T0 + 1000, [row()]));
    expect(removedSent(cleared.batches)).toEqual([false]);
  });

  it("FB-88: a turn during a link gap clears only an older removal of the same core run", () => {
    for (const [turnAt, removedAt] of [
      [T0 + 2000, null],
      [T0 + 500, T0 + 1000],
    ] as const) {
      const roster = harness();
      roster.apply(ready(T0));
      // The user's removal is the core's alone: the plugin's copy stays shown.
      roster.remove(S1, T0 + 1000);
      const startedAt = new Date(turnAt).toISOString();
      roster.apply(
        ready(T0 + 3000, { lastTurn: { startedAt, endedAt: null, resultSubtype: null } }),
      );
      expect(roster.store.entry(S1)?.record.removedAt).toBe(removedAt);
    }
  });

  it("FB-88: the last hook time reaches the core's record, so the next boot's seed has it", () => {
    const roster = harness();
    roster.apply(hook("SessionStart", T0, { source: "startup" }));
    roster.apply(hook("UserPromptSubmit", T0 + 1000));
    const record = roster.store.entry(S1)?.record as SessionRecord;
    expect(record.lastHookAt).toBe(T0 + 1000);
    expect(storedOwnSession(record, S1).lastHookAt).toBe(new Date(T0 + 1000).toISOString());
  });

  it("FB-50: a hub-continued session inside an ignored folder reaches the core", () => {
    const roots = () => [{ projectId: "prj_A", rootPath: "/w/a", ignoredFolders: ["wt"] }];
    const hosted = claudeRoster({ ...options(), roots });
    hosted.expectHost(S1, { title: null, projectId: "prj_A" });
    // A poll may list it before the host's `ready`.
    hosted.apply(poll(T0, [row({ cwd: "/w/a/wt/x" })]));
    expect(hosted.store.entry(S1)).toBeDefined();
    hosted.apply(ready(T0 + 1000, { cwd: "/w/a/wt/x" }));
    expect(hosted.store.entry(S1)?.record).toMatchObject({ holder: "host", live: true });
    const other = claudeRoster({ ...options(), roots });
    other.apply(poll(T0, [row({ cwd: "/w/a/wt/x" })]));
    expect(other.store.entry(S1)).toBeUndefined();
  });

  it("a row over the contract's caps does not cost the batch its other sessions", () => {
    const { batches, sessions } = shadowed();
    sessions.apply(
      poll(T0, [row({ pid: 0, kind: "k".repeat(80) }), row({ sessionId: S2, pid: 77 })]),
    );
    expect(batches).toHaveLength(1);
    EventSchemas["session.batch"].parse(batches[0]);
    expect(batches[0]?.items).toHaveLength(2);
  });

  it("an invalid item is left out alone, logged once and sent whole once valid", () => {
    const warn = vi.fn();
    const emitted: SessionBatchData[] = [];
    const emitter = new BatchEmitter(
      (batch) => {
        emitted.push(batch);
        return undefined;
      },
      { warn } as never,
    );
    const origin = { source: "poll", at: new Date(T0).toISOString() };
    const at = { wall: T0, mono: 0 };
    const good = { record: recordOf(S2), memory: memory() };
    const bad = { record: recordOf(S1, { pid: 1.5 }), memory: memory() };
    emitter.emit([bad, good], origin, at);
    emitter.emit([bad, good], origin, at);
    const ids = () =>
      emitted.flatMap((b) => b.items.map((i) => ("upsert" in i ? i.upsert.sessionId : "")));
    expect(ids()).toEqual([S2]);
    expect(warn.mock.calls).toEqual([["session_item_invalid", { sessionId: S1, field: "pid" }]]);
    bad.record.pid = 5;
    emitter.emit([bad], origin, at);
    expect(ids()).toEqual([S2, S1]);
  });

  it("a start time out of the contract's range is sent as none and freezes nothing", () => {
    const { batches, sessions } = shadowed();
    const startedAt = (T0 - 60_000) * 1000; // microseconds
    sessions.apply(poll(T0, [row({ startedAt })]));
    sessions.apply(poll(T0 + 10_000, [row({ startedAt, status: "busy" })]));
    expect(batches).toHaveLength(2);
    for (const batch of batches) EventSchemas["session.batch"].parse(batch);
    const last = batches[1]?.items[0];
    expect(last && "upsert" in last ? last.upsert.state : null).toBe("working");
  });

  it("a cleared removal on a dropped item goes out with the next accepted one", () => {
    const { batches, sessions } = shadowed();
    sessions.load([storedOwnSession(recordOf(S1, { removedAt: T0 - 1000 }), S1)], T0);
    const entry = sessions.entry(S1);
    if (!entry) throw new Error("no entry");
    sessions.expectHost(S1, { title: null, projectId: "prj_A" });
    entry.record.pid = 1.5;
    sessions.apply(ready(T0 + 10, { claudePid: null }));
    expect(removedSent(batches)).toEqual([]);
    entry.record.pid = 5;
    sessions.apply(ready(T0 + 20, { claudePid: null }));
    expect(removedSent(batches)).toEqual([false]);
  });

  it("sessions.resend carries the marks of the last sent item (a cleared removal)", () => {
    const upserts = (batches: SessionBatchData[]) =>
      batches.flatMap((batch) =>
        batch.items.flatMap((item) => ("upsert" in item ? [item.upsert] : [])),
      );
    const stored = recordOf(S1, { removedAt: T0 - 1000, live: true, lastHookAt: T0 - 5000 });
    const { batches, sessions } = shadowed();
    sessions.load([storedOwnSession(stored, S1)], T0);
    sessions.expectHost(S1, { title: null, projectId: "prj_A" });
    sessions.apply(ready(T0 + 10));
    sessions.apply(ready(T0 + 20));
    sessions.apply(poll(T0 + 1000, [row()]));
    expect(removedSent(batches)).toEqual([false]);
    batches.length = 0;
    sessions.resend([S1], T0 + 1100);
    expect(upserts(batches)[0]?.removed).toBe(false);
    // A later ordinary item replaces the marks: the next resend no longer clears a removal.
    sessions.apply(poll(T0 + 2000, [row({ status: "busy" })]));
    batches.length = 0;
    sessions.resend([S1], T0 + 2100);
    expect(upserts(batches)[0]?.removed).toBeUndefined();
  });
});

describe("sessions.resend (P4b-3)", () => {
  const upserts = (batches: SessionBatchData[]) =>
    batches.flatMap((batch) =>
      batch.items.flatMap((item) => ("upsert" in item ? [item.upsert] : [])),
    );

  it("sends a session whole again, as a first item, with the origin `resend`", () => {
    const { batches, sessions } = shadowed();
    sessions.apply(poll(T0, [row()]));
    sessions.apply(poll(T0 + 10_000, [row({ status: "busy" })]));
    batches.length = 0;
    sessions.resend([S1, "unknown"], T0 + 20_000);
    expect(batches).toHaveLength(1);
    expect(batches[0]?.origin).toMatchObject({ source: "resend", sampled: false });
    const [item] = upserts(batches);
    expect(item).toMatchObject({ sessionId: S1, cwd: "/w/a", state: "working", live: true });
    expect(Object.keys(item ?? {})).toEqual(
      expect.arrayContaining([
        "cwd",
        "state",
        "stateSince",
        "activity",
        "holder",
        "steer",
        "model",
      ]),
    );
    EventSchemas["session.batch"].parse(batches[0]);
    // The next ordinary signal diffs from the resent item: nothing new, nothing sent.
    sessions.apply(poll(T0 + 30_000, [row({ status: "busy" })]));
    expect(batches).toHaveLength(1);
  });

  it("a resent removal keeps the time of the removal", () => {
    const record = recordOf(S1, { live: false, state: "asleep", removedAt: T0 + 500 });
    const sent: SessionBatchData[] = [];
    const origin = { source: "poll", at: new Date(T0).toISOString() };
    const at = { wall: T0, mono: 0 };
    const emitter = new BatchEmitter((batch) => {
      sent.push(batch);
      return undefined;
    });
    const input = { record, memory: memory() };
    emitter.emit([input], origin, at);
    emitter.emit([input], origin, at, true);
    expect(upserts(sent)[1]).toMatchObject({ removed: true, at: toTime(T0 + 500) });
  });
});
