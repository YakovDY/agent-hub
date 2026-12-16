/**
 * The hook field census (AD-35, C15): the union of top-level field names seen per event, for
 * doctor (story 1.11). Names only, never values. It counts admitted hooks only (a hook dropped
 * as outside leaves no trace) and is persisted in `meta.hook_field_census` whenever it grows.
 */
import type { Logger } from "@agent-hub/core/internal/log";
import { type Db, getMeta, setMeta } from "@agent-hub/core/internal/store/db";
import { CENSUS_FIELDS_MAX, CENSUS_NAME_MAX, isHookEvent } from "./meta.ts";

export const CENSUS_META_KEY = "hook_field_census";

/**
 * A stored last-seen time is rewritten at most this often (one write per field per hour), so a
 * busy hook stream does not write the store on every hook.
 */
export const CENSUS_SEEN_PERSIST_MS = 3_600_000;

interface FieldState {
  /** Last time a hook carried the field (epoch ms); null when loaded from the old shape. */
  seen: number | null;
  /** The time last written to the store (null: never written with a time). */
  persisted: number | null;
}

/**
 * Persisted shape `{v: 2, events: {<event>: {<field>: <last seen ms>}}}`; the E01 shape
 * `{<event>: [<field>, ...]}` still loads, with unknown (null) times and no staleness verdict.
 */
export class HookCensus {
  private readonly db: Db;
  private readonly log: Logger | undefined;
  private readonly fields = new Map<string, Map<string, FieldState>>();

  constructor(db: Db, log?: Logger) {
    this.db = db;
    this.log = log;
    this.load();
  }

  /**
   * Adds the names of one admitted hook seen at `at` (epoch ms); persists when the union grew
   * or a stored time is at least an hour older than `at`.
   */
  add(event: string, names: readonly string[], at: number = Date.now()): void {
    if (!isHookEvent(event)) return;
    let known = this.fields.get(event);
    if (!known) {
      known = new Map();
      this.fields.set(event, known);
    }
    let dirty = false;
    for (const name of names) {
      if (name.length === 0 || name.length > CENSUS_NAME_MAX) continue;
      const state = known.get(name);
      if (state) {
        state.seen = Math.max(state.seen ?? 0, at);
        if (state.persisted === null || state.seen - state.persisted >= CENSUS_SEEN_PERSIST_MS) {
          dirty = true;
        }
        continue;
      }
      if (known.size >= CENSUS_FIELDS_MAX) break;
      known.set(name, { seen: at, persisted: null });
      dirty = true;
    }
    if (dirty) this.persist();
  }

  /** Field names per event, sorted. */
  toJSON(): Record<string, string[]> {
    const out: Record<string, string[]> = {};
    for (const event of [...this.fields.keys()].sort()) {
      out[event] = [...(this.fields.get(event)?.keys() ?? [])].sort();
    }
    return out;
  }

  /** Last-seen epoch ms per event and field (null: unknown), sorted. */
  seenJSON(): Record<string, Record<string, number | null>> {
    const out: Record<string, Record<string, number | null>> = {};
    for (const event of [...this.fields.keys()].sort()) {
      const fields: Record<string, number | null> = {};
      for (const name of [...(this.fields.get(event)?.keys() ?? [])].sort()) {
        fields[name] = this.fields.get(event)?.get(name)?.seen ?? null;
      }
      out[event] = fields;
    }
    return out;
  }

  private load(): void {
    let raw: string | null;
    try {
      raw = getMeta(this.db, CENSUS_META_KEY);
    } catch {
      return;
    }
    if (raw === null) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.log?.warn("hook_census_unreadable");
      return;
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return;
    const record = parsed as Record<string, unknown>;
    const events = record.v === 2 ? record.events : null;
    if (events !== null && typeof events === "object" && !Array.isArray(events)) {
      for (const [event, fields] of Object.entries(events)) {
        if (fields === null || typeof fields !== "object" || Array.isArray(fields)) continue;
        for (const [name, seen] of Object.entries(fields)) {
          const at = typeof seen === "number" && Number.isFinite(seen) ? seen : null;
          this.restore(event, name, at);
        }
      }
      return;
    }
    for (const [event, names] of Object.entries(record)) {
      if (!Array.isArray(names)) continue;
      for (const name of names) if (typeof name === "string") this.restore(event, name, null);
    }
  }

  private restore(event: string, name: string, seen: number | null): void {
    if (!isHookEvent(event) || name.length === 0 || name.length > CENSUS_NAME_MAX) return;
    let known = this.fields.get(event);
    if (!known) {
      known = new Map();
      this.fields.set(event, known);
    }
    if (known.size >= CENSUS_FIELDS_MAX) return;
    known.set(name, { seen, persisted: seen });
  }

  private persist(): void {
    try {
      const events: Record<string, Record<string, number | null>> = {};
      for (const [event, fields] of [...this.fields].sort(([a], [b]) => a.localeCompare(b))) {
        const times: Record<string, number | null> = {};
        for (const [name, state] of [...fields].sort(([a], [b]) => a.localeCompare(b))) {
          times[name] = state.seen;
        }
        events[event] = times;
      }
      setMeta(this.db, CENSUS_META_KEY, JSON.stringify({ v: 2, events }));
      for (const fields of this.fields.values()) {
        for (const state of fields.values()) state.persisted = state.seen;
      }
    } catch (error) {
      this.log?.error("hook_census_write_failed", {
        code: String((error as { code?: unknown }).code ?? "unknown"),
      });
    }
  }
}
