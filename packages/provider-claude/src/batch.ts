/**
 * The Claude plugin's session batches (FB-49 P4b-2b; built as a shadow in P4b-2a). `ClaudeSessions`
 * keeps its sessions in a private store and tells the core about them only through
 * `session.batch`: after each signal it diffs every touched session's persisted fields and
 * memory projection against what it last emitted and sends one batch (chunked under the
 * contract limits), none when nothing changed.
 *
 * Persisted fields are the record's columns the v2 upsert can carry; memory fields are what the
 * session's wire adds (never stored). Both are kept as JSON-ready values so a diff is a string
 * comparison per key.
 */

import type { SessionRecord } from "@agent-hub/contract";
import { toTime } from "@agent-hub/contract";
import { type EventData, EventSchemas, PROVIDER_V2_LIMITS } from "@agent-hub/contract/provider/v2";
import type { Stamp } from "@agent-hub/platform/clock";
import type { Logger } from "@agent-hub/platform/log";
import type { z } from "zod";
import type { Change } from "./sessions.ts";

export type SessionBatchData = EventData<"session.batch">;
export type BatchUpsert = z.infer<(typeof EventSchemas)["session.upsert"]>;
export type BatchOrigin = NonNullable<SessionBatchData["origin"]>;
/**
 * Delivers one batch to the core (`ctx.emit` in production, which returns nothing; the test
 * harness applies it to a core roster and returns the core's changes, synchronously).
 */
export type BatchCallback = (batch: SessionBatchData, at: Stamp) => readonly Change[] | undefined;

/** The wire fields of a session that are not stored: what `memoryView` shows. */
export interface BatchMemory {
  steer: BatchUpsert["steer"];
  toolErrorAt: BatchUpsert["toolErrorAt"];
  backgroundTasks: BatchUpsert["backgroundTasks"];
  warning: string | null;
  display: BatchUpsert["display"];
  /** The reads; the core composes them with its settings records. */
  model: BatchUpsert["model"];
  effort: BatchUpsert["effort"];
  /** FB-110: the permission mode; null: not known. */
  permissionMode: BatchUpsert["permissionMode"];
}

/** One touched session as the emitter takes it. */
export interface BatchInput {
  record: SessionRecord;
  memory: BatchMemory;
  /** The plugin revived the session (clears a removal, user's included): send `removed: false`. */
  unremove?: boolean;
  /** The agent started work at this time (ms): the core clears an older removal (FB-88). */
  workedAt?: number;
  /** The hub launched or hosts it: a first item says so, and ignored folders do not apply. */
  hubOwned?: boolean;
  /** Called when the item is accepted for sending (not when it is dropped). */
  accepted?: () => void;
}

type Persisted = Record<string, unknown>;

interface Projection {
  /** The record object last emitted for; another object with the id means the session was recreated. */
  record: SessionRecord;
  persisted: Persisted;
  /** null: nothing sent yet (boot load). */
  memory: BatchMemory | null;
  /** The one-shot marks of the last item sent (`removed: false`, `workedAt`), for a resend (P4b-3). */
  marks: { unremove: boolean; workedAt: number | undefined };
}

/**
 * Sent whole when any member changes: the core's derived times cannot then diverge. `removed` is
 * not a member: the plugin decides it (a ghost drop sends `true`, a revive `false`), so a user's
 * removal, which only the core knows, is never undone by an unrelated hook.
 */
const STATE_GROUP = [
  "state",
  "waitingFor",
  "activity",
  "stateSince",
  "activitySince",
  "lastActivityAt",
  "lastTurnEndAt",
  "prompted",
  "live",
] as const;

const PLAIN = [
  "title",
  "pid",
  "origin",
  "holder",
  "endReason",
  "startedAt",
  "createdAt",
  "alert",
  "alertAt",
  "lastHookAt",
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
  "permissionMode",
] as const;

/** The CLI's own strings and PIDs are unchecked; the contract caps them, so the batch does too. */
const capped = (value: string | null, max: number): string | null =>
  value === null ? null : value.slice(0, max);

/** Past year 9999 `toISOString` leaves the contract's date form: a time the CLI garbled is none. */
const MAX_TIME_MS = Date.parse("9999-12-31T23:59:59.999Z");
export const reportedTime = (ms: number | null): string | null =>
  ms === null || !(ms >= 0 && ms <= MAX_TIME_MS) ? null : toTime(ms);

const orNull = (ms: number | null): string | null => (ms === null ? null : toTime(ms));

/** The persisted part of a record, as the upsert's wire form. */
export function persistedOf(record: SessionRecord): Persisted {
  return {
    state: record.state,
    waitingFor: capped(record.waitingFor, 64),
    activity: { kind: record.activityKind, tool: capped(record.currentTool, 256) },
    stateSince: toTime(record.stateSince),
    activitySince: toTime(record.activitySince),
    lastActivityAt: toTime(record.lastActivityAt),
    lastTurnEndAt: orNull(record.lastTurnEndAt),
    prompted: record.prompted,
    removed: record.removedAt !== null,
    live: record.live,
    title: record.title,
    pid: record.pid !== null && record.pid > 0 ? record.pid : null,
    origin: record.origin,
    holder: record.holder,
    endReason: record.endReason,
    startedAt: reportedTime(record.startedAt),
    ...(record.createdAt == null ? {} : { createdAt: reportedTime(record.createdAt) }),
    alert: capped(record.alert, 64),
    alertAt: orNull(record.alertAt),
    lastHookAt: orNull(record.lastHookAt),
    kind: capped(record.kind, 64),
    backgroundId: capped(record.backgroundId, 256),
    backgroundState: capped(record.backgroundState, 64),
  };
}

const NO_MARKS = { unremove: false, workedAt: undefined } as const;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export class BatchEmitter {
  private readonly lastSent = new Map<string, Projection>();
  private readonly callback: BatchCallback;
  private readonly log: Logger | undefined;
  /** Sessions with a dropped item already logged (until one goes through). */
  private readonly dropped = new Set<string>();

  constructor(callback: BatchCallback, log?: Logger) {
    this.callback = callback;
    this.log = log;
  }

  /** Boot: the core holds the raw records; what is sent is the diff from them. */
  seedRaw(raw: SessionRecord, entryRecord: SessionRecord): void {
    this.lastSent.set(raw.sessionId, {
      record: entryRecord,
      persisted: persistedOf(raw),
      memory: null,
      marks: NO_MARKS,
    });
  }

  /** The record was changed outside a signal and the core's copy alike: take it as already sent. */
  resync(record: SessionRecord): void {
    const known = this.lastSent.get(record.sessionId);
    if (known?.record !== record) return;
    this.lastSent.set(record.sessionId, { ...known, persisted: persistedOf(record) });
  }

  /** The plugin dropped the session: its next appearance is a first item again. */
  forget(sessionId: string): void {
    this.lastSent.delete(sessionId);
    this.dropped.delete(sessionId);
  }

  /**
   * Builds the items of `records` against what was last emitted and emits them in chunks
   * (at most `batchItems` items and `eventBytes` bytes each); nothing when nothing changed.
   * Returns what the callback returned for each chunk, in order.
   */
  emit(
    records: readonly BatchInput[],
    origin: BatchOrigin,
    at: Stamp,
    /** P4b-3 (`sessions.resend`): every item whole, as a first item, with the last sent marks. */
    whole = false,
  ): Change[] {
    const items: SessionBatchData["items"] = [];
    const base = Buffer.byteLength(JSON.stringify({ origin, items: [] }));
    for (const input of records) {
      const built = this.itemOf(input, whole);
      if (!built) continue;
      const item = { upsert: built.item };
      // `title` and `backgroundTasks` are uncapped in the record: a lone item over the limit
      // cannot be sent at all (the core would drop the whole event). Skip it, keep its last
      // sent projection, and say so.
      if (base + Buffer.byteLength(JSON.stringify(item)) + 1 > PROVIDER_V2_LIMITS.eventBytes) {
        this.drop("session_item_too_large", input.record.sessionId);
        continue;
      }
      // One invalid field would make the core refuse every item of the batch: leave only this
      // one out, unsent, so a later valid state goes through whole.
      const checked = EventSchemas["session.upsert"].safeParse(built.item);
      if (!checked.success) {
        const field = String(checked.error.issues[0]?.path[0] ?? "");
        this.drop("session_item_invalid", input.record.sessionId, { field });
        continue;
      }
      this.dropped.delete(input.record.sessionId);
      input.accepted?.();
      this.lastSent.set(input.record.sessionId, built.next);
      items.push(item);
    }
    if (items.length === 0) return [];
    const changes: Change[] = [];
    const send = (chunk: SessionBatchData["items"]) => {
      const returned = this.callback({ origin, items: chunk }, at);
      if (returned) changes.push(...returned);
    };
    let chunk: SessionBatchData["items"] = [];
    let bytes = base;
    for (const item of items) {
      const size = Buffer.byteLength(JSON.stringify(item)) + 1;
      if (
        chunk.length > 0 &&
        (chunk.length >= PROVIDER_V2_LIMITS.batchItems ||
          bytes + size > PROVIDER_V2_LIMITS.eventBytes)
      ) {
        send(chunk);
        chunk = [];
        bytes = base;
      }
      chunk.push(item);
      bytes += size;
    }
    send(chunk);
    return changes;
  }

  private drop(event: string, sessionId: string, fields: Record<string, string> = {}): void {
    if (this.dropped.has(sessionId)) return;
    this.dropped.add(sessionId);
    this.log?.warn(event, { sessionId, ...fields });
  }

  private itemOf(
    input: BatchInput,
    whole: boolean,
  ): { item: BatchUpsert; next: Projection } | null {
    const { record, memory } = input;
    const id = record.sessionId;
    const persisted = persistedOf(record);
    const known = this.lastSent.get(id);
    // A session the core pruned and the plugin recreated is a new record object: first-seen again.
    // A resend treats it so too: the core lost the item, so nothing sent before can be assumed.
    const before = whole || known?.record !== record ? undefined : known;
    const first = before === undefined;
    // A resend carries the marks of the last sent item along with this one's own.
    const unremove = input.unremove === true || (whole && known?.marks.unremove === true);
    const workedAt = input.workedAt ?? (whole ? known?.marks.workedAt : undefined);
    const item: Record<string, unknown> = { sessionId: id };
    let changed = first;
    if (first) {
      item.cwd = record.cwd;
      if (input.hubOwned === true) item.hubOwned = true;
    }
    for (const key of PLAIN) {
      // A key without a value is one not reported (FB-113: an unknown `createdAt`).
      if (persisted[key] === undefined) continue;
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
    // Fact times the core cannot derive from an item's own fields; `removed` is the plugin's call.
    const removedNow = persisted.removed === true && before?.persisted.removed !== true;
    if (removedNow) {
      item.removed = true;
      changed = true;
    } else if (unremove) {
      item.removed = false;
      changed = true;
    }
    if (workedAt !== undefined) {
      item.workedAt = toTime(workedAt);
      changed = true;
    }
    // A resent removal keeps its own time too.
    if (removedNow && (whole || !first) && record.removedAt !== null)
      item.at = toTime(record.removedAt);
    else if (first) item.at = toTime(record.firstSeenAt);
    const next: Projection = { record, persisted, memory, marks: { unremove, workedAt } };
    if (!changed) {
      // Nothing to send, but the projection moves on (the diff base is the last seen state).
      this.lastSent.set(id, { ...next, marks: known?.marks ?? NO_MARKS });
      return null;
    }
    return { item: item as BatchUpsert, next };
  }
}
