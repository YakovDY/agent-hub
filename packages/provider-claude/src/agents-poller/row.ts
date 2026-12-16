/**
 * `claude agents --json` rows (AD-25 `AgentRow`). The output lists every session on the Mac,
 * so parsed rows stay in memory: the roster drops the ones outside the registered roots in the
 * same tick, and nothing here logs, stores or records a row. The schema lives in the contract
 * (doctor checks against it too); it is re-exported here for the core.
 */
import { AgentRow } from "@agent-hub/contract";

export { AgentRow };

export type ParseFailure = "bad_json" | "not_array";

/** Bounds of the key-set census (names only): sets per poll, keys per set, name length. */
export const ROW_KEY_SETS_MAX = 32;
export const ROW_KEYS_MAX = 64;
export const ROW_KEY_NAME_MAX = 64;

export type ParsedAgents =
  | {
      ok: true;
      rows: AgentRow[];
      droppedRows: number;
      /** Distinct sorted key sets of every object item (valid or not), for doctor's census. */
      keySets: string[][];
    }
  | { ok: false; reason: ParseFailure };

/**
 * The distinct sorted top-level key sets of the object items of `items`: at most 32 sets of at
 * most 64 names, each name 1–64 characters (longer names are left out). Values are never read.
 */
export function rowKeySets(items: readonly unknown[]): string[][] {
  const seen = new Set<string>();
  const sets: string[][] = [];
  for (const item of items) {
    if (sets.length >= ROW_KEY_SETS_MAX) break;
    if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
    const keys = Object.keys(item)
      .filter((key) => key.length > 0 && key.length <= ROW_KEY_NAME_MAX)
      .sort()
      .slice(0, ROW_KEYS_MAX);
    const id = JSON.stringify(keys);
    if (seen.has(id)) continue;
    seen.add(id);
    sets.push(keys);
  }
  return sets;
}

/**
 * Parses the whole stdout. Invalid JSON or a non-array top level fails the poll; a single row
 * that does not match `AgentRow` is dropped and counted (its key set still goes to the census).
 */
export function parseAgentsJson(stdout: string): ParsedAgents {
  let raw: unknown;
  try {
    raw = JSON.parse(stdout);
  } catch {
    return { ok: false, reason: "bad_json" };
  }
  if (!Array.isArray(raw)) return { ok: false, reason: "not_array" };
  const rows: AgentRow[] = [];
  let droppedRows = 0;
  for (const item of raw) {
    const parsed = AgentRow.safeParse(item);
    if (parsed.success) rows.push(parsed.data);
    else droppedRows += 1;
  }
  return { ok: true, rows, droppedRows, keySets: rowKeySets(raw) };
}
