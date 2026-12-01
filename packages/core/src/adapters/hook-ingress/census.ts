/**
 * The hook field census (AD-35, C15): the union of top-level field names seen per event, for
 * doctor (story 1.11). Names only, never values. It counts admitted hooks only (a hook dropped
 * as outside leaves no trace) and is persisted in `meta.hook_field_census` whenever it grows.
 */
import type { Logger } from "../../log.ts";
import { type Db, getMeta, setMeta } from "../../store/db.ts";
import { CENSUS_FIELDS_MAX, CENSUS_NAME_MAX, isHookEvent } from "./meta.ts";

export const CENSUS_META_KEY = "hook_field_census";

export class HookCensus {
  private readonly db: Db;
  private readonly log: Logger | undefined;
  private readonly fields = new Map<string, Set<string>>();

  constructor(db: Db, log?: Logger) {
    this.db = db;
    this.log = log;
    this.load();
  }

  /** Adds the names of one admitted hook; persists when the union grew. */
  add(event: string, names: readonly string[]): void {
    if (!isHookEvent(event)) return;
    let known = this.fields.get(event);
    if (!known) {
      known = new Set();
      this.fields.set(event, known);
    }
    let grew = false;
    for (const name of names) {
      if (name.length === 0 || name.length > CENSUS_NAME_MAX || known.has(name)) continue;
      if (known.size >= CENSUS_FIELDS_MAX) break;
      known.add(name);
      grew = true;
    }
    if (grew) this.persist();
  }

  /** Field names per event, sorted. */
  toJSON(): Record<string, string[]> {
    const out: Record<string, string[]> = {};
    for (const event of [...this.fields.keys()].sort()) {
      out[event] = [...(this.fields.get(event) ?? [])].sort();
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
    for (const [event, names] of Object.entries(parsed)) {
      if (!Array.isArray(names)) continue;
      this.add(
        event,
        names.filter((name): name is string => typeof name === "string"),
      );
    }
  }

  private persist(): void {
    try {
      setMeta(this.db, CENSUS_META_KEY, JSON.stringify(this.toJSON()));
    } catch (error) {
      this.log?.error("hook_census_write_failed", {
        code: String((error as { code?: unknown }).code ?? "unknown"),
      });
    }
  }
}
