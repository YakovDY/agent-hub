/**
 * P4b-2a: the shadow batches `ClaudeSessions` builds for the parity harness: first items are
 * complete, later ones carry only what changed, nothing changed emits nothing, big signals are
 * split under the contract limits, a boot load carries its corrections, removal times are exact
 * and with the callback absent no projection is computed.
 */
import { EventSchemas, PROVIDER_V2_LIMITS } from "@agent-hub/contract/provider/v2";
import { Membership } from "@agent-hub/core/internal/domain/membership";
import { Roster } from "@agent-hub/core/internal/domain/roster";
import type { SessionRecord } from "@agent-hub/core/internal/store/sessions";
import { afterEach, describe, expect, it, vi } from "vitest";
import { claudeRoster } from "../../core/test/support/claude-roster.ts";
import type { AgentRow } from "./agents-poller/row.ts";
import { ClaudeSessions } from "./sessions.ts";
import { persistedOf, type SessionBatchData, ShadowEmitter, type ShadowMemory } from "./shadow.ts";

const T0 = Date.parse("2026-12-01T10:00:00.000Z");
const S1 = "11111111-1111-4111-8111-111111111111";
const S2 = "22222222-2222-4222-8222-222222222222";
const HOUR = 3_600_000;

const options = () => ({
  roots: () => [{ projectId: "prj_A", rootPath: "/w/a" }],
  isAlive: () => true,
  hookGraceMs: 1000,
  rosterWindowMs: 48 * HOUR,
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
  const roster = new Roster(options());
  const sessions = new ClaudeSessions({
    ...options(),
    roster,
    onShadowBatch: (batch) => batches.push(batch),
  });
  return { batches, roster, sessions };
}

const memory = (): ShadowMemory => ({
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
  vi.restoreAllMocks();
});

describe("shadow batches", () => {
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
        "removed",
        "live",
        "title",
        "pid",
        "origin",
        "holder",
        "endReason",
        "startedAt",
        "alert",
        "alertAt",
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
    const emitter = new ShadowEmitter((batch) => emitted.push(batch));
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
      expect.arrayContaining(["state", "waitingFor", "activity", "stateSince", "removed", "live"]),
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
    const emitter = new ShadowEmitter((batch) => emitted.push(batch));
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
    const emitter = new ShadowEmitter((batch) => emitted.push(batch));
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
    sessions.load([a, b], T0 + 10);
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
    const emitter = new ShadowEmitter((batch) => emitted.push(batch));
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

  it("through the parity harness a session that goes gone stays in parity", () => {
    const roster = claudeRoster({ ...options(), historyMs: 90 * 24 * HOUR });
    roster.load([], T0);
    roster.apply(poll(T0, [row({ pid: 77 })]));
    roster.apply(poll(T0 + 1000, [])); // missed once
    roster.apply(poll(T0 + 2000, [])); // X1: gone
    expect(roster.entry(S1)?.record.live).toBe(false);
  });

  it("computes nothing without the callback", () => {
    const emit = vi.spyOn(ShadowEmitter.prototype, "emit");
    const seed = vi.spyOn(ShadowEmitter.prototype, "seedRaw");
    const roster = new Roster(options());
    const sessions = new ClaudeSessions({ ...options(), roster });
    sessions.load([], T0);
    sessions.apply(poll(T0, [row()]));
    sessions.expectHost(S1, { title: null, projectId: "prj_A" });
    expect(emit).not.toHaveBeenCalled();
    expect(seed).not.toHaveBeenCalled();
  });
});
