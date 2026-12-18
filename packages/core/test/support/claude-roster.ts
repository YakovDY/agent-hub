/**
 * The store and Claude's rules as one object, the shape the roster tests were written for:
 * `apply` and Claude's own methods go to `ClaudeSessions`, everything else to the core `Roster`.
 *
 * P4b-2b: Claude's sessions reach the core only as `session.batch`. This harness stands for the
 * runtime: every batch `ClaudeSessions` emits is validated against the contract (schema and
 * `eventBytes`), converted with the runtime's own code (`upsertItemOf`, `endedItemOf`), applied
 * with `Roster.applyBatch` and read back through `memoryView`, exactly as `ProviderRuntime` does,
 * and the core's changes are returned to the caller (so a test's `apply(signal)` still yields the
 * session changes). Core-owned calls (removal, seen marks, titles, sweeps, counters) go to the
 * core roster only: the plugin does not know about them, as in production.
 */
import type { Session } from "@agent-hub/contract";
import { EventSchemas, PROVIDER_V2_LIMITS } from "@agent-hub/contract/provider/v2";
import { ClaudeSessions, type ClaudeSessionsOptions } from "@agent-hub/provider-claude/sessions";
import type { Signal } from "@agent-hub/provider-claude/signals";
import type { MeasuredSignal } from "../../src/domain/metrics/index.ts";
import { type Change, Roster, type RosterOptions } from "../../src/domain/roster.ts";
import { storedOwnSession } from "../../src/providers/runtime/seed.ts";
import {
  endedItemOf,
  type MemorySettings,
  memoryView,
  type SessionMemory,
  upsertItemOf,
} from "../../src/providers/runtime/session-memory.ts";
import type { SessionRecord } from "../../src/store/sessions.ts";

const CLAUDE = "claude";

/** Record fields only the core knows: a test reads them from, and a direct write goes to, both. */
const CORE_OWNED = new Set(["removedAt", "hubTitle", "seenTurnEndAt", "warning", "updatedAt"]);

type SettingsWire = (
  sessionId: string,
  transcriptModel: string | null,
  transcriptEffort: string | null,
) => Partial<Session>;

type OpenHost = {
  sessionId: string;
  hostPid: number;
  claudePid: number | null;
  origin?: "launch" | "continue";
};

/** `store` is the plain `Roster`: its `entry` sees every provider, the proxy's only Claude's. */
export type ClaudeRoster = Omit<
  Roster & ClaudeSessions,
  "load" | "setSettingsWire" | "forgetProject"
> & {
  readonly store: Roster;
  /** Raw stored records: the core loads them as stored, the plugin gets them as `sessions.seed`. */
  load(records: readonly SessionRecord[], now: number, openHosts?: readonly OpenHost[]): void;
  /** Installs the settings composer (the runtime's `settings` option); test-only. */
  setSettingsWire(wire: SettingsWire): void;
  forgetProject(projectId: string): void;
};

export interface ClaudeRosterOptions
  extends RosterOptions,
    Omit<ClaudeSessionsOptions, "roots" | "membership" | "historyMs" | "emit" | "log"> {
  /** What `main.ts`'s `onSession` does with the core's changes of a batch (rows, events). */
  onCommit?: (signal: MeasuredSignal, changes: Change[]) => void;
}

export function claudeRoster(options: ClaudeRosterOptions): ClaudeRoster {
  const { onCommit, ...rest } = options;
  const roster = new Roster(rest);
  const memory = new Map<string, SessionMemory>();
  let composer: MemorySettings | undefined;
  const base = memoryView(memory, (id, model, effort) => composer?.(id, model, effort));
  roster.provider(CLAUDE, {
    // Without a composer a session shows no model or effort (the runtime has none for Claude then).
    wire: (record) => {
      const wire = base.wire(record);
      if (composer === undefined) {
        delete wire.model;
        delete wire.effort;
        delete wire.effortSource;
      }
      return wire;
    },
    warning: base.warning,
  });

  /** A boot load's batches are applied silently: nobody listens yet (rows and events skipped). */
  let loading = false;
  const emit: ClaudeSessionsOptions["emit"] = (batch, at) => {
    const parsed = EventSchemas["session.batch"].safeParse(batch);
    if (!parsed.success) {
      throw new Error(`batch fails EventSchemas["session.batch"]: ${parsed.error.message}`);
    }
    const bytes = Buffer.byteLength(JSON.stringify(batch));
    if (bytes > PROVIDER_V2_LIMITS.eventBytes) {
      throw new Error(`batch is ${bytes} bytes, over ${PROVIDER_V2_LIMITS.eventBytes}`);
    }
    const placed = new Set<string>();
    const items = parsed.data.items.map((item) => {
      if (!("upsert" in item)) return endedItemOf(memory, item.ended.sessionId, item.ended);
      const { upsert } = item;
      const id = upsert.sessionId;
      // The runtime rejects a first upsert without `cwd` and `state` for a session it does not hold.
      if (
        roster.entry(id) === undefined &&
        !placed.has(id) &&
        (upsert.cwd === undefined || upsert.state === undefined)
      ) {
        throw new Error(`first item of ${id} lacks cwd or state`);
      }
      placed.add(id);
      return upsertItemOf(memory, id, upsert, () => at.wall);
    });
    const changes = roster.applyBatch(CLAUDE, items, at);
    const origin = parsed.data.origin;
    if (!loading) {
      onCommit?.(
        origin
          ? {
              kind: "batch",
              at: { ...at, wall: Date.parse(origin.at) },
              source: origin.source,
              settle: origin.settle === true,
              ...(origin.sampled === false ? { sampled: false } : {}),
            }
          : { kind: "batch", at },
        changes,
      );
    }
    return changes;
  };

  const claude = new ClaudeSessions({
    ...rest,
    roots: rest.roots,
    membership: roster.membership,
    ...(rest.historyMs === undefined ? {} : { historyMs: rest.historyMs }),
    emit,
  });

  const apply = (signal: Signal | { kind: "sweep"; at: { wall: number; mono: number } }) =>
    signal.kind === "sweep" ? roster.sweep(signal.at) : claude.apply(signal);

  return new Proxy(roster, {
    get(_target, key) {
      if (key === "apply") return apply;
      if (key === "store") return roster;
      if (key === "load") {
        return (
          records: readonly SessionRecord[],
          now: number,
          openHosts?: readonly OpenHost[],
        ) => {
          roster.load(
            records.map((record) => ({ record: { ...record } })),
            now,
          );
          loading = true;
          try {
            claude.load(
              records.map((record) => storedOwnSession(record, record.sessionId)),
              now,
              openHosts,
            );
          } finally {
            loading = false;
          }
        };
      }
      if (key === "setSettingsWire") {
        return (wire: SettingsWire) => {
          composer = (id, model, effort) => wire(id, model, effort);
        };
      }
      if (key === "forgetProject") {
        return (projectId: string) => {
          roster.forgetProject(projectId);
          claude.forgetProject(
            rest
              .roots()
              .map((root) => root.projectId)
              .filter((id) => id !== projectId),
          );
        };
      }
      if (key === "entry") {
        // The plugin's entry, its record showing what only the core knows (removal, hub title,
        // seen mark, warning, updated time); a direct write of such a field lands in both copies.
        return (sessionId: string) => {
          const entry = claude.entry(sessionId);
          if (!entry) return entry;
          return new Proxy(entry, {
            get(target, field) {
              if (field !== "record") return Reflect.get(target, field);
              return new Proxy(target.record, {
                get(record, name) {
                  if (typeof name === "string" && CORE_OWNED.has(name)) {
                    const core = roster.entry(sessionId)?.record;
                    if (core) return (core as unknown as Record<string, unknown>)[name];
                  }
                  return Reflect.get(record, name);
                },
                set(record, name, value) {
                  // A test's direct write stands for state both sides already hold (a stored
                  // row, the user's removal): it lands in both copies, and the plugin takes it
                  // as already sent.
                  const core = roster.entry(sessionId)?.record;
                  if (core && typeof name === "string") {
                    (core as unknown as Record<string, unknown>)[name] = value;
                  }
                  const done = Reflect.set(record, name, value);
                  claude.resync(sessionId);
                  return done;
                },
              });
            },
          });
        };
      }
      const inClaude = key in claude;
      const owner = inClaude ? claude : roster;
      const value = (owner as unknown as Record<string | symbol, unknown>)[key];
      if (typeof value !== "function") return value;
      return value.bind(owner);
    },
  }) as unknown as ClaudeRoster;
}
