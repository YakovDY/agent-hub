/**
 * A newer core may send a value of an enum that this library does not know. Inside API v1 that is
 * an addition, so it must not break anything: an answer or an event that fails its schema only
 * because of such values is passed on as the core sent it, and `onUnknown` is told. Anything else
 * that does not match is an error.
 */

import { callSafely } from "./listeners.ts";

/** A schema as the library reads it: zod's, or anything with `parse`. */
export interface Schema<T> {
  parse(value: unknown): T;
  safeParse?(
    value: unknown,
  ): { success: true; data: T } | { success: false; error: { issues: readonly unknown[] } };
  /** Rewrites what the core sent before it is checked (see `ConversationPageSchema`). */
  prepare?(value: unknown): unknown;
}

/** One value that this library does not know, and where it is in the answer. */
export interface UnknownValue {
  path: readonly PropertyKey[];
  value: unknown;
}

/** Told about values a newer core sent; a good place for a log line. */
export type OnUnknown = (values: readonly UnknownValue[]) => void;

/** An unknown value, and one the schema knows in its place (absent: there is none to give). */
interface Found extends UnknownValue {
  known?: unknown;
}

interface Issue {
  code?: string;
  path: readonly PropertyKey[];
  values?: readonly unknown[];
  errors?: readonly (readonly Issue[])[];
}

function valueAt(input: unknown, path: readonly PropertyKey[]): unknown {
  let value = input;
  for (const key of path) {
    if (typeof value !== "object" || value === null) return undefined;
    value = (value as Record<PropertyKey, unknown>)[key];
  }
  return value;
}

/**
 * The unknown values behind `issues`, or null when something else is wrong too: a missing field,
 * another type, a broken rule.
 */
function unknownValues(
  issues: readonly Issue[],
  input: unknown,
  base: readonly PropertyKey[],
): Found[] | null {
  const found: Found[] = [];
  for (const issue of issues) {
    const value = valueAt(input, issue.path);
    const path = [...base, ...issue.path];
    if (issue.code === "invalid_value") {
      // zod reports a missing enum field this way too: only a value of the right type counts.
      if (value === null || typeof value !== typeof issue.values?.[0]) return null;
      found.push({ path, value, known: issue.values?.[0] });
    } else if (issue.code === "invalid_union") {
      const branches = issue.errors ?? [];
      if (branches.length === 0) {
        // A discriminated union that has no branch for this name.
        if (typeof value !== "string") return null;
        found.push({ path, value });
        continue;
      }
      let inBranch: Found[] | null = null;
      for (const branch of branches) {
        inBranch = unknownValues(branch, value, path);
        if (inBranch) break;
      }
      if (!inBranch) return null;
      found.push(...inBranch);
    } else return null;
  }
  return found;
}

/** Puts `value` at `path`; false when there is nothing to put it into. */
function putAt(root: unknown, path: readonly PropertyKey[], value: unknown): boolean {
  const key = path.at(-1);
  const parent = valueAt(root, path.slice(0, -1));
  if (key === undefined || typeof parent !== "object" || parent === null) return false;
  (parent as Record<PropertyKey, unknown>)[key] = value;
  return true;
}

/**
 * `json` read with `schema`. Unknown enum values do not fail it: the value is then returned as
 * the core sent it (so a type may name fewer values than arrive: always have a branch for
 * "something else"). The rest is still read by the schema, with its defaults. Throws the schema's
 * error for anything else.
 */
export function readTolerant<T>(schema: Schema<T>, json: unknown, onUnknown?: OnUnknown): T {
  const input = schema.prepare ? schema.prepare(json) : json;
  if (!schema.safeParse) return schema.parse(input);
  const all: Found[] = [];
  // A copy where a known value stands for each unknown one, so that the schema can do its work.
  let copy = input;
  for (;;) {
    const result = schema.safeParse(copy);
    if (result.success) {
      for (const { path, value } of all) putAt(result.data, path, value);
      if (all.length > 0) tell(onUnknown, all);
      return result.data;
    }
    const found = unknownValues(result.error.issues as readonly Issue[], copy, []);
    if (!found || found.length === 0) throw result.error;
    if (all.length === 0) copy = structuredClone(input);
    all.push(...found);
    if (found.some(({ path, known }) => known === undefined || !putAt(copy, path, known))) {
      // An unknown branch of a union: nothing can stand for it.
      tell(onUnknown, all);
      return input as T;
    }
  }
}

function tell(onUnknown: OnUnknown | undefined, found: readonly Found[]): void {
  if (!onUnknown) return;
  callSafely(() => onUnknown(found.map(({ path, value }) => ({ path, value }))));
}

/** The `data` of an event read with its schema; null when it is malformed. */
export function readEventData<T>(
  schema: Schema<T>,
  data: unknown,
  onUnknown?: OnUnknown,
): T | null {
  try {
    return readTolerant(schema, data, onUnknown);
  } catch {
    return null;
  }
}
