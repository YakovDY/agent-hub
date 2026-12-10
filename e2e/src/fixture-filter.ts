/**
 * Fixture filter (C15, AD-36): of a raw `claude agents --json` array, or of the dev ingress's
 * record-mode hook lines, keep only entries whose `cwd` lies under agent-hub's own `sandbox/`,
 * with that prefix replaced by `$SANDBOX` in every string. Anything from another folder is
 * dropped here and written nowhere.
 */
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { isUnder } from "./support/paths.ts";

export const SANDBOX_TOKEN = "$SANDBOX";

function realOrResolved(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** Replaces each of `roots` (longest first) by `$SANDBOX` in every string of `value`. */
function replacePrefix(value: unknown, roots: readonly string[]): unknown {
  if (typeof value === "string") {
    return roots.reduce((text, root) => text.split(root).join(SANDBOX_TOKEN), value);
  }
  if (Array.isArray(value)) return value.map((item) => replacePrefix(item, roots));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, replacePrefix(item, roots)]),
    );
  }
  return value;
}

/** The sandbox rows of `raw` (anything not an array gives none), prefix replaced. */
export function filterFixtureRows(
  raw: unknown,
  sandboxRoot: string,
  realpath: (path: string) => string = realOrResolved,
): Array<Record<string, unknown>> {
  if (!Array.isArray(raw)) return [];
  const root = realpath(sandboxRoot);
  // The realpath and the given spelling (e.g. /private/var and /var on macOS).
  const spellings = [...new Set([root, resolve(sandboxRoot)])].sort((a, b) => b.length - a.length);
  const kept: Array<Record<string, unknown>> = [];
  for (const row of raw) {
    if (row === null || typeof row !== "object" || Array.isArray(row)) continue;
    const cwd = (row as Record<string, unknown>).cwd;
    if (typeof cwd !== "string") continue;
    const real = realpath(cwd);
    if (!isUnder(real, root)) continue;
    const copy = replacePrefix({ ...row, cwd: real }, spellings) as Record<string, unknown>;
    kept.push(copy);
  }
  return kept;
}

/**
 * Replaces `sandboxRoot` by `$SANDBOX`, then `home` by `$HOME`, in every string of `value`
 * (both the realpath and the given spelling of each, longest first). For recorded SDK
 * messages, whose strings carry paths anywhere (tool input, results, cwd).
 */
export function scrubPaths(
  value: unknown,
  sandboxRoot: string,
  home: string,
  realpath: (path: string) => string = realOrResolved,
): unknown {
  const spellingsOf = (path: string) =>
    [...new Set([realpath(path), resolve(path)])].sort((a, b) => b.length - a.length);
  const sandboxed = replacePrefix(value, spellingsOf(sandboxRoot));
  return replaceWith(sandboxed, spellingsOf(home), HOME_TOKEN);
}

export const HOME_TOKEN = "$HOME";

function replaceWith(value: unknown, roots: readonly string[], token: string): unknown {
  if (typeof value === "string") {
    return roots.reduce((text, root) => text.split(root).join(token), value);
  }
  if (Array.isArray(value)) return value.map((item) => replaceWith(item, roots, token));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, replaceWith(item, roots, token)]),
    );
  }
  return value;
}

/** One record-mode line of the dev ingress: receive time and the redacted payload. */
export interface RecordedHook {
  at: number;
  payload: Record<string, unknown>;
}

/** One session's hooks in receive order; `offsetMs` from its first hook. */
export interface HookSequence {
  sessionId: string;
  /** `cwd` of the first hook, prefix replaced (`$SANDBOX/…`). */
  cwd: string;
  hooks: Array<{ offsetMs: number; payload: Record<string, unknown> }>;
}

/** Parses record-mode JSON lines; malformed lines are skipped. */
export function parseRecordLines(text: string): RecordedHook[] {
  const out: RecordedHook[] = [];
  for (const line of text.split("\n")) {
    if (line.trim().length === 0) continue;
    try {
      const parsed = JSON.parse(line) as Partial<RecordedHook>;
      if (typeof parsed.at === "number" && parsed.payload && typeof parsed.payload === "object") {
        out.push({ at: parsed.at, payload: parsed.payload });
      }
    } catch {
      // skipped
    }
  }
  return out;
}

/**
 * The sandbox hooks of `records`, prefix replaced, grouped per `session_id` in receive order.
 * A hook whose `cwd` is missing or outside `sandboxRoot` is dropped.
 */
export function filterHookRecords(
  records: readonly RecordedHook[],
  sandboxRoot: string,
  realpath: (path: string) => string = realOrResolved,
): HookSequence[] {
  const root = realpath(sandboxRoot);
  const spellings = [...new Set([root, resolve(sandboxRoot)])].sort((a, b) => b.length - a.length);
  const bySession = new Map<string, HookSequence & { start: number }>();
  for (const { at, payload } of [...records].sort((a, b) => a.at - b.at)) {
    const cwd = payload.cwd;
    const sessionId = payload.session_id;
    if (typeof cwd !== "string" || typeof sessionId !== "string") continue;
    if (!isUnder(realpath(cwd), root)) continue;
    const copy = replacePrefix({ ...payload, cwd: realpath(cwd) }, spellings) as Record<
      string,
      unknown
    >;
    let sequence = bySession.get(sessionId);
    if (!sequence) {
      sequence = { sessionId, cwd: String(copy.cwd), hooks: [], start: at };
      bySession.set(sessionId, sequence);
    }
    sequence.hooks.push({ offsetMs: Math.round(at - sequence.start), payload: copy });
  }
  return [...bySession.values()].map(({ start: _start, ...sequence }) => sequence);
}

/** `Notification` types the E01 rows read (H11, H12). */
export const E01_NOTIFICATION_TYPES = ["permission_prompt", "idle_prompt"];

/**
 * The E01 events (and `Notification(<type>)` of the types rows H11/H12 read) that appear in
 * no sequence (OQ-E01-6); doctor's census reports them as "not observed".
 */
export function notObservedOf(sequences: readonly HookSequence[], events: readonly string[]) {
  const payloads = sequences.flatMap((sequence) => sequence.hooks.map((hook) => hook.payload));
  const seen = new Set(payloads.map((payload) => String(payload.hook_event_name)));
  const types = new Set(
    payloads
      .filter((payload) => payload.hook_event_name === "Notification")
      .map((payload) => String(payload.notification_type)),
  );
  return [
    ...events.filter((event) => !seen.has(event)),
    ...E01_NOTIFICATION_TYPES.filter((type) => !types.has(type)).map(
      (type) => `Notification(${type})`,
    ),
  ];
}

/** Writes filtered rows as pretty JSON, creating the directory. */
export function writeFixture(path: string, rows: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(rows, null, 2)}\n`);
}

export const REPO_TOKEN = "$REPO";

/** The keys a Swttch 0.39.1 registry entry is known to hold, per object. */
const REGISTRY_KNOWN: Record<string, readonly string[]> = {
  "": ["pid", "sessionId", "workingDir", "startedAt", "owner", "control"],
  owner: ["pid", "argv1"],
  control: ["port", "token"],
};

function startedMs(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? Number.NEGATIVE_INFINITY : ms;
  }
  return Number.NEGATIVE_INFINITY;
}

/**
 * The newest entry (by `startedAt`) whose `workingDir` realpath is `repoRoot` or under it, or
 * null. Entries of other folders are skipped here and never returned or printed.
 */
export function selectRegistryEntry(
  entries: readonly unknown[],
  repoRoot: string,
  realpath: (path: string) => string = realOrResolved,
): Record<string, unknown> | null {
  const root = realpath(repoRoot);
  let best: Record<string, unknown> | null = null;
  for (const entry of entries) {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue;
    const record = entry as Record<string, unknown>;
    if (typeof record.workingDir !== "string") continue;
    if (!isUnder(realpath(record.workingDir), root)) continue;
    if (best === null || startedMs(record.startedAt) > startedMs(best.startedAt)) best = record;
  }
  return best;
}

/**
 * A registry entry made safe to commit: `control.token` → `<token>`, `owner.argv1` →
 * `<argv1>`, `workingDir` → `$REPO` plus its path under `repoRoot`, and the value of every key
 * a 0.39.1 entry does not know → `<redacted>`. Other values (PIDs, port, session id, start
 * time) are kept.
 */
export function scrubRegistryEntry(
  entry: Record<string, unknown>,
  repoRoot: string,
  realpath: (path: string) => string = realOrResolved,
): Record<string, unknown> {
  const root = realpath(repoRoot);
  const scrub = (value: Record<string, unknown>, at: string): Record<string, unknown> => {
    const known = REGISTRY_KNOWN[at] ?? [];
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      const path = at === "" ? key : `${at}.${key}`;
      if (!known.includes(key)) out[key] = "<redacted>";
      else if (path === "control.token") out[key] = "<token>";
      else if (path === "owner.argv1") out[key] = "<argv1>";
      else if (path === "workingDir") {
        const real = typeof item === "string" ? realpath(item) : "";
        out[key] = isUnder(real, root) ? `${REPO_TOKEN}${real.slice(root.length)}` : "<redacted>";
      } else if (REGISTRY_KNOWN[path]) {
        out[key] =
          item === null || item === undefined
            ? item
            : typeof item === "object" && !Array.isArray(item)
              ? scrub(item as Record<string, unknown>, path)
              : "<redacted>";
      } else out[key] = item;
    }
    return out;
  };
  return scrub(entry, "");
}
