/**
 * A newer core may send a value of an enum that this library does not know. Inside API v1 that is
 * an addition, so it must not break anything: an answer or an event that fails its schema only
 * because of such values is passed on as the core sent it, and `onUnknown` is told. Anything else
 * that does not match is an error.
 */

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
): UnknownValue[] | null {
  const found: UnknownValue[] = [];
  for (const issue of issues) {
    const value = valueAt(input, issue.path);
    const path = [...base, ...issue.path];
    if (issue.code === "invalid_value") {
      // zod reports a missing enum field this way too: only a value of the right type counts.
      if (value === null || typeof value !== typeof issue.values?.[0]) return null;
      found.push({ path, value });
    } else if (issue.code === "invalid_union") {
      const branches = issue.errors ?? [];
      if (branches.length === 0) {
        // A discriminated union that has no branch for this name.
        if (typeof value !== "string") return null;
        found.push({ path, value });
        continue;
      }
      let inBranch: UnknownValue[] | null = null;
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

/**
 * `json` read with `schema`. Unknown enum values do not fail it: the value is then returned as
 * the core sent it (so a type may name fewer values than arrive: always have a branch for
 * "something else"). Throws the schema's error for anything else.
 */
export function readTolerant<T>(schema: Schema<T>, json: unknown, onUnknown?: OnUnknown): T {
  const input = schema.prepare ? schema.prepare(json) : json;
  if (!schema.safeParse) return schema.parse(input);
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const found = unknownValues(result.error.issues as readonly Issue[], input, []);
  if (!found || found.length === 0) throw result.error;
  onUnknown?.(found);
  return input as T;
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
