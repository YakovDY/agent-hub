/**
 * Reading what another hub sent. Everything is checked against the contract's schemas, but a
 * newer core may know enum values this one does not (design 3.4): such a value is mapped to a
 * neutral one, so the object is not lost. An object that still does not fit is dropped.
 */

interface Issue {
  code: string;
  path: PropertyKey[];
  values?: unknown[];
}

export interface Schema<T> {
  safeParse(
    value: unknown,
  ): { success: true; data: T } | { success: false; error: { issues: unknown[] } };
}

/** Neutral enum values, the first the schema knows wins. */
const NEUTRAL = ["unknown", "other", "thinking", "none", "idle", "info", "off"];
const MAX_ROUNDS = 8;

type Holder = Record<PropertyKey, unknown>;

function holderOf(root: unknown, path: PropertyKey[]): Holder | null {
  let at: unknown = root;
  for (const key of path.slice(0, -1)) {
    if (typeof at !== "object" || at === null) return null;
    at = (at as Holder)[key];
  }
  return typeof at === "object" && at !== null ? (at as Holder) : null;
}

/** What to put in place of an unknown value, in the order tried; `undefined` removes it. */
function replacements(issue: Issue): unknown[] {
  const values = issue.values ?? [];
  const neutral = NEUTRAL.filter((value) => values.includes(value));
  return [...neutral.slice(0, 1), null, undefined, values[0]];
}

export function tolerantParse<T>(schema: Schema<T>, value: unknown): T | null {
  let result = schema.safeParse(value);
  if (result.success) return result.data;
  const copy = structuredClone(value);
  /** Replacements already tried per path. */
  const tried = new Map<string, number>();
  for (let round = 0; round < MAX_ROUNDS * 4 && !result.success; round += 1) {
    const issue = (result.error.issues as Issue[]).find(
      (candidate) => candidate.code === "invalid_value" && candidate.path.length > 0,
    );
    if (!issue) return null;
    const holder = holderOf(copy, issue.path);
    const key = issue.path.at(-1);
    if (holder === null || key === undefined) return null;
    const id = issue.path.map(String).join(".");
    const step = tried.get(id) ?? 0;
    const options = replacements(issue);
    if (step >= options.length) return null;
    tried.set(id, step + 1);
    const next = options[step];
    if (next === undefined && step === 2) delete holder[key];
    else holder[key] = next;
    result = schema.safeParse(copy);
  }
  return result.success ? result.data : null;
}

const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
/** Keys that hold a time: `createdAt`, `stateSince`, `since`. */
const TIME_KEY = /(?:At|Since)$|^since$/;

/** A time that does not exist, or would leave the years 0 to 9999, stays as it is. */
function shiftTime(time: string, offsetMs: number): string {
  const at = Date.parse(time) - offsetMs;
  if (Number.isNaN(at)) return time;
  const shifted = new Date(at).toISOString();
  return TIME.test(shifted) ? shifted : time;
}

/**
 * Moves every time of a parsed value into this computer's clock: `offsetMs` is how far the other
 * clock runs ahead.
 */
export function shiftTimes<T>(value: T, offsetMs: number): T {
  if (offsetMs === 0) return value;
  if (Array.isArray(value)) return value.map((item) => shiftTimes(item, offsetMs)) as T;
  if (typeof value !== "object" || value === null) return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === "__proto__") continue;
    out[key] =
      typeof item === "string" && TIME_KEY.test(key) && TIME.test(item)
        ? shiftTime(item, offsetMs)
        : shiftTimes(item, offsetMs);
  }
  return out as T;
}
