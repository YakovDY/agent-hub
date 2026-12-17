/**
 * The P4b-2a parity harness: a second, plain core `Roster` fed only by the `session.batch` data
 * `ClaudeSessions` would emit (its shadow callback), through the runtime's own conversion and view
 * code. After every Claude call that emitted, the shadow's stored records and wire sessions must
 * equal the real roster's, or the harness throws naming the first difference.
 */
import { EventSchemas, PROVIDER_V2_LIMITS } from "@agent-hub/contract/provider/v2";
import type { SessionBatchData } from "@agent-hub/provider-claude/shadow";
import type { Stamp } from "../../src/domain/clock.ts";
import { Roster, type RosterEntry, type RosterOptions } from "../../src/domain/roster.ts";
import {
  endedItemOf,
  type MemorySettings,
  memoryView,
  type SessionMemory,
  upsertItemOf,
} from "../../src/providers/runtime/session-memory.ts";
import type { SessionRecord } from "../../src/store/sessions.ts";

const CLAUDE = "claude";
/** Fields no parity claim covers: bookkeeping that differs by design. */
const IGNORED = new Set(["updatedAt", "lastHookAt"]);

export interface ClaudeShadow {
  /** The batch callback to give `ClaudeSessions`. */
  onBatch: (batch: SessionBatchData, at: Stamp) => void;
  /** Mirrors a boot load (raw records, as stored). */
  load: (records: readonly SessionRecord[], now: number) => void;
  /** Mirrors a test's direct write of a core-owned record field (`removedAt`, ...). */
  mirrorField: (sessionId: string, key: string, value: unknown) => void;
  /** The shadow store (for mirrored core-owned calls). */
  readonly roster: Roster;
  setSettings: (settings: MemorySettings) => void;
  /** Compares both rosters when a batch arrived since the last comparison. */
  verify: (real: Roster) => void;
  /** Batches applied so far (tests of the harness itself). */
  readonly batches: number;
}

export function claudeShadow(real: Roster, options: RosterOptions): ClaudeShadow {
  const roster = new Roster({
    roots: options.roots,
    rosterWindowMs: options.rosterWindowMs,
    ...(options.historyMs === undefined ? {} : { historyMs: options.historyMs }),
    membership: real.membership,
    ...(options.log ? { log: options.log } : {}),
  });
  const memory = new Map<string, SessionMemory>();
  let settings: MemorySettings | undefined;
  roster.provider(
    CLAUDE,
    memoryView(memory, (id, model, effort) => settings?.(id, model, effort)),
  );
  let dirty = false;
  let batches = 0;
  return {
    roster,
    get batches() {
      return batches;
    },
    mirrorField(sessionId, key, value) {
      const entry = roster.entry(sessionId);
      if (entry) (entry.record as unknown as Record<string, unknown>)[key] = value;
    },
    setSettings(next) {
      settings = next;
    },
    load(records, now) {
      roster.load(
        records.map((record): RosterEntry => ({ record: { ...record } })),
        now,
      );
    },
    onBatch(batch, at) {
      const parsed = EventSchemas["session.batch"].safeParse(batch);
      if (!parsed.success) {
        throw new Error(
          `shadow batch fails EventSchemas["session.batch"]: ${parsed.error.message}`,
        );
      }
      const bytes = Buffer.byteLength(JSON.stringify(batch));
      if (bytes > PROVIDER_V2_LIMITS.eventBytes) {
        throw new Error(`shadow batch is ${bytes} bytes, over ${PROVIDER_V2_LIMITS.eventBytes}`);
      }
      const items = parsed.data.items.map((item) =>
        "upsert" in item
          ? upsertItemOf(memory, item.upsert.sessionId, item.upsert, () => at.wall)
          : endedItemOf(memory, item.ended.sessionId, item.ended),
      );
      roster.applyBatch(CLAUDE, items, at);
      batches += 1;
      dirty = true;
    },
    verify(realRoster) {
      if (!dirty) return;
      dirty = false;
      compare(realRoster, roster);
    },
  };
}

/** JSON with sorted keys at every level (records compare key-order-insensitively). */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    v !== null && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : // The wire's `Time` has millisecond precision and production clocks are `Date.now()`;
        // only a test clock with a fractional wall can differ below that.
        typeof v === "number"
        ? Math.floor(v)
        : v,
  );
}

function compare(real: Roster, shadow: Roster): void {
  const realRecords = new Map(real.recordsOf(CLAUDE).map((r) => [r.sessionId, r]));
  const shadowRecords = new Map(shadow.recordsOf(CLAUDE).map((r) => [r.sessionId, r]));
  for (const id of realRecords.keys()) {
    if (!shadowRecords.has(id)) throw new Error(`parity: session ${id} missing in the shadow`);
  }
  for (const id of shadowRecords.keys()) {
    if (!realRecords.has(id)) throw new Error(`parity: session ${id} only in the shadow`);
  }
  for (const [id, a] of realRecords) {
    const b = shadowRecords.get(id) as SessionRecord;
    for (const key of Object.keys(a) as Array<keyof SessionRecord>) {
      if (IGNORED.has(key)) continue;
      if (canonical(a[key]) !== canonical(b[key])) {
        throw new Error(
          `parity: session ${id} record.${key}: real ${JSON.stringify(a[key])} vs shadow ${JSON.stringify(b[key])}`,
        );
      }
    }
    for (const key of Object.keys(b)) {
      if (!IGNORED.has(key) && !(key in a))
        throw new Error(`parity: session ${id} record.${key} only in the shadow`);
    }
    const wa = JSON.stringify(real.wire(a));
    const wb = JSON.stringify(shadow.wire(b));
    if (wa !== wb) {
      const ja = JSON.parse(wa) as Record<string, unknown>;
      const jb = JSON.parse(wb) as Record<string, unknown>;
      const keys = new Set([...Object.keys(ja), ...Object.keys(jb)]);
      for (const key of keys) {
        if (JSON.stringify(ja[key]) !== JSON.stringify(jb[key])) {
          throw new Error(
            `parity: session ${id} wire.${key}: real ${JSON.stringify(ja[key])} vs shadow ${JSON.stringify(jb[key])}`,
          );
        }
      }
      throw new Error(
        `parity: session ${id} wire key order: real ${Object.keys(ja).join(",")} vs shadow ${Object.keys(jb).join(",")}`,
      );
    }
  }
}
