/**
 * Shadow batches (FB-49 P4b-2a). Claude still writes the shared roster directly; with a shadow
 * callback set, `ClaudeSessions` also builds the `session.batch` it WOULD emit for each signal, by
 * diffing every touched session's persisted fields and memory projection against what it last
 * emitted. A test harness applies those batches to a second, plain core `Roster` and compares.
 * Production never sets the callback, so none of this runs there.
 *
 * Persisted fields are the record's columns the v2 upsert can carry; memory fields are what the
 * session's wire adds (never stored). Both are kept as JSON-ready values so a diff is a string
 * comparison per key.
 */
import { toTime } from "@agent-hub/contract";
import {
  type EventData,
  type EventSchemas,
  PROVIDER_V2_LIMITS,
} from "@agent-hub/contract/provider/v2";
import type { Stamp } from "@agent-hub/core/internal/domain/clock";
import type { SessionRecord } from "@agent-hub/core/internal/store/sessions";
import type { z } from "zod";

export type SessionBatchData = EventData<"session.batch">;
export type ShadowUpsert = z.infer<(typeof EventSchemas)["session.upsert"]>;
export type ShadowOrigin = NonNullable<SessionBatchData["origin"]>;
export type ShadowCallback = (batch: SessionBatchData, at: Stamp) => void;

/** The wire fields of a session that are not stored: what `memoryView` shows. */
export interface ShadowMemory {
  steer: ShadowUpsert["steer"];
  toolErrorAt: ShadowUpsert["toolErrorAt"];
  backgroundTasks: ShadowUpsert["backgroundTasks"];
  warning: string | null;
  display: ShadowUpsert["display"];
  /** Only while the settings wire is set (the real wire has the keys then). */
  model?: ShadowUpsert["model"];
  effort?: ShadowUpsert["effort"];
}

type Persisted = Record<string, unknown>;

interface Projection {
  /** The record object last emitted for; another object with the id means the session was recreated. */
  record: SessionRecord;
  persisted: Persisted;
  /** null: nothing sent yet (boot load). */
  memory: ShadowMemory | null;
}

/** Sent whole when any member changes: the core's derived times cannot then diverge. */
const STATE_GROUP = [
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
] as const;

const PLAIN = [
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
] as const;

const MEMORY_KEYS = [
  "steer",
  "toolErrorAt",
  "backgroundTasks",
  "warning",
  "display",
  "model",
  "effort",
] as const;

const orNull = (ms: number | null): string | null => (ms === null ? null : toTime(ms));

/** The persisted part of a record, as the upsert's wire form. */
export function persistedOf(record: SessionRecord): Persisted {
  return {
    state: record.state,
    waitingFor: record.waitingFor,
    activity: { kind: record.activityKind, tool: record.currentTool },
    stateSince: toTime(record.stateSince),
    activitySince: toTime(record.activitySince),
    lastActivityAt: toTime(record.lastActivityAt),
    lastTurnEndAt: orNull(record.lastTurnEndAt),
    prompted: record.prompted,
    removed: record.removedAt !== null,
    live: record.live,
    title: record.title,
    pid: record.pid,
    origin: record.origin,
    holder: record.holder,
    endReason: record.endReason,
    startedAt: orNull(record.startedAt),
    alert: record.alert,
    alertAt: orNull(record.alertAt),
    kind: record.kind,
    backgroundId: record.backgroundId,
    backgroundState: record.backgroundState,
  };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export class ShadowEmitter {
  private readonly lastSent = new Map<string, Projection>();
  private readonly callback: ShadowCallback;

  constructor(callback: ShadowCallback) {
    this.callback = callback;
  }

  /** Boot: the roster holds the raw records; what is sent is the diff from them. */
  seedRaw(raw: SessionRecord, entryRecord: SessionRecord): void {
    this.lastSent.set(raw.sessionId, {
      record: entryRecord,
      persisted: persistedOf(raw),
      memory: null,
    });
  }

  /**
   * Builds the items of `records` against what was last emitted and emits them in chunks
   * (at most `batchItems` items and `eventBytes` bytes each); nothing when nothing changed.
   */
  emit(
    records: readonly { record: SessionRecord; memory: ShadowMemory }[],
    origin: ShadowOrigin,
    at: Stamp,
  ): void {
    const items: SessionBatchData["items"] = [];
    for (const { record, memory } of records) {
      const item = this.itemOf(record, memory);
      if (item) items.push({ upsert: item });
    }
    if (items.length === 0) return;
    const base = Buffer.byteLength(JSON.stringify({ origin, items: [] }));
    let chunk: SessionBatchData["items"] = [];
    let bytes = base;
    for (const item of items) {
      const size = Buffer.byteLength(JSON.stringify(item)) + 1;
      if (
        chunk.length > 0 &&
        (chunk.length >= PROVIDER_V2_LIMITS.batchItems ||
          bytes + size > PROVIDER_V2_LIMITS.eventBytes)
      ) {
        this.callback({ origin, items: chunk }, at);
        chunk = [];
        bytes = base;
      }
      chunk.push(item);
      bytes += size;
    }
    this.callback({ origin, items: chunk }, at);
  }

  private itemOf(record: SessionRecord, memory: ShadowMemory): ShadowUpsert | null {
    const id = record.sessionId;
    const persisted = persistedOf(record);
    const known = this.lastSent.get(id);
    // A session the core pruned and the plugin recreated is a new record object: first-seen again.
    const before = known?.record === record ? known : undefined;
    const first = before === undefined;
    const item: Record<string, unknown> = { sessionId: id };
    let changed = first;
    if (first) item.cwd = record.cwd;
    for (const key of PLAIN) {
      if (first || !same(before.persisted[key], persisted[key])) {
        item[key] = persisted[key];
        changed = true;
      }
    }
    const groupChanged =
      first || STATE_GROUP.some((key) => !same(before.persisted[key], persisted[key]));
    if (groupChanged) {
      for (const key of STATE_GROUP) {
        // `prompted` is a plain boolean on the wire: a legacy `null` is never sent.
        if (key === "prompted" && persisted.prompted === null) continue;
        item[key] = persisted[key];
      }
      changed = true;
    }
    const seen = before?.memory ?? null;
    for (const key of MEMORY_KEYS) {
      const value = memory[key];
      if (value === undefined && seen?.[key] === undefined) continue;
      if (seen === null || !same(seen[key], value)) {
        item[key] = value;
        changed = true;
      }
    }
    // Fact times the core cannot derive from an item's own fields.
    const removedNow = persisted.removed === true && before?.persisted.removed !== true;
    if (removedNow && first && record.removedAt !== record.firstSeenAt) {
      throw new Error("shadow_gap: removedAt and firstSeenAt differ on a first item");
    }
    if (removedNow && record.removedAt !== null) item.at = toTime(record.removedAt);
    else if (first) item.at = toTime(record.firstSeenAt);
    this.lastSent.set(id, { record, persisted, memory });
    return changed ? (item as ShadowUpsert) : null;
  }
}
