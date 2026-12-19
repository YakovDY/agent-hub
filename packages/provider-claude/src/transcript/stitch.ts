/**
 * Orphan-parent stitching (FB-52). The Agent SDK's `getSessionMessages` rebuilds a
 * conversation by walking `parentUuid` back from the newest message. When Claude Code could
 * not write a reply (a full disk), the next message names a `parentUuid` that is not in the
 * file, and the walk stops there: everything before the gap disappears.
 *
 * This is the one raw read of the main transcript AD-7 allows besides the SDK, and it runs
 * only to check one parent link: the oldest returned message's `parentUuid` must be a row of
 * the file. When it is not, the rows written before that message are handed back to the SDK
 * through an in-memory `sessionStore` (so the SDK's own row filtering and chain walk apply to
 * the earlier part unchanged), and the result is joined to the later part with a gap marker.
 * Repeated while the earlier part breaks again. Any file problem returns the SDK's own answer.
 *
 * FB-93: the same way reaches past a context compaction. The `compact_boundary` row has
 * `parentUuid: null` and names the row before it in `logicalParentUuid`, so the SDK's walk stops
 * at it. Scope `recent` (every live path) never goes past it and parses only the file's part
 * after the last boundary; scope `all` (older pages across a compaction, the outline, search)
 * hands the rows before each boundary back to the SDK, one segment at a time.
 */
import { readdirSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

type Json = Record<string, unknown>;

/** The in-memory store the SDK reads an earlier segment from. */
export interface SegmentStore {
  load(key: { projectKey: string; sessionId: string }): Promise<unknown[] | null>;
  append(key: { projectKey: string; sessionId: string }, entries: unknown[]): Promise<void>;
}

/** Reads one segment of a session through the SDK. */
export type ReadSegment = (store: SegmentStore) => Promise<readonly unknown[]>;

export const GAP_NOTICE_SUBTYPE = "reply_not_saved";

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_SEGMENTS = 64;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Claude Code's project folder name for a working directory. */
export function projectFolderName(dir: string): string {
  return dir.replace(/[^a-zA-Z0-9]/g, "-");
}

/** The session's transcript file, or null when it cannot be found. */
export function locateTranscript(root: string, sessionId: string, dir: string): string | null {
  if (!SAFE_ID.test(sessionId)) return null;
  const direct = join(root, projectFolderName(dir), `${sessionId}.jsonl`);
  try {
    if (statSync(direct).isFile()) return direct;
  } catch {
    // Long paths get a hash suffix in Claude Code's folder name: look through the folders.
  }
  try {
    for (const folder of readdirSync(root)) {
      const candidate = join(root, folder, `${sessionId}.jsonl`);
      try {
        if (statSync(candidate).isFile()) return candidate;
      } catch {
        // not in this folder
      }
    }
  } catch {
    return null;
  }
  return null;
}

function uuidOf(message: unknown): string | null {
  return isObject(message) && typeof message.uuid === "string" ? message.uuid : null;
}

/** The transcript file's text, or null when it cannot be read (the SDK's answer then stands). */
export async function readTranscriptText(path: string | null): Promise<string | null> {
  if (path === null) return null;
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

/** The newest rows are at the end of the file: look there first (a compacted session's head). */
const TAIL_FIRST = 4_000_000;

function find(text: string, needle: string): number {
  if (text.length > TAIL_FIRST) {
    const at = text.indexOf(needle, text.length - TAIL_FIRST);
    if (at >= 0) return at;
  }
  return text.indexOf(needle);
}

/** The row `uuid` names when the text finds it cheaply (one line parsed), else undefined. */
function quickRow(text: string, uuid: string): Json | undefined {
  const at = find(text, `"uuid":"${uuid}"`);
  if (at < 0) return undefined;
  const start = text.lastIndexOf("\n", at) + 1;
  const end = text.indexOf("\n", at);
  try {
    const row: unknown = JSON.parse(text.slice(start, end < 0 ? undefined : end));
    return isObject(row) && row.uuid === uuid ? row : undefined;
  } catch {
    return undefined;
  }
}

function hasRow(text: string, uuid: string): boolean {
  return find(text, `"uuid":"${uuid}"`) >= 0;
}

/** Claude Code's `compact_boundary` row with a `logicalParentUuid` (FB-93). */
function logicalParentOf(row: Json | undefined): string | null {
  return row !== undefined &&
    row.type === "system" &&
    row.subtype === "compact_boundary" &&
    typeof row.logicalParentUuid === "string"
    ? row.logicalParentUuid
    : null;
}

/**
 * FB-93: the SDK drops `subtype` from a system message, so the boundary of a compaction reads
 * as an anonymous notice. Gives every subtype-less system message of `messages` its row's
 * subtype when that row is a `compact_boundary` (one indexed line per system message), and says
 * whether the first message is a boundary whose logical parent is in the file (an earlier part
 * exists). Returns the same array when nothing changed.
 */
export function markBoundaries(
  messages: readonly unknown[],
  text: string | null,
): { messages: readonly unknown[]; earlier: boolean } {
  const anonymous = (message: unknown): boolean =>
    isObject(message) && message.type === "system" && message.subtype === undefined;
  if (text === null || !messages.some(anonymous)) return { messages, earlier: false };
  let changed = false;
  let earlier = false;
  const out = messages.map((message, index) => {
    if (!isObject(message) || !anonymous(message)) return message;
    const uuid = uuidOf(message);
    const row = uuid === null ? undefined : quickRow(text, uuid);
    if (row?.subtype !== "compact_boundary") return message;
    changed = true;
    if (index === 0) {
      const logical = logicalParentOf(row);
      earlier = logical !== null && hasRow(text, logical);
    }
    return { ...message, subtype: "compact_boundary" };
  });
  return { messages: changed ? out : messages, earlier };
}

function parseRows(text: string): Json[] {
  const rows: Json[] = [];
  for (const line of text.split("\n")) {
    if (line.length === 0) continue;
    try {
      const row: unknown = JSON.parse(line);
      if (isObject(row)) rows.push(row);
    } catch {
      // a partial last line, or garbage: skipped like the SDK does
    }
  }
  return rows;
}

/**
 * Where the last compaction's boundary row starts, or 0. The part of the file before it is
 * not needed to stitch the recent part (FB-93), so it is never parsed on the live paths.
 */
function lastBoundaryStart(text: string): number {
  const at = text.lastIndexOf('"subtype":"compact_boundary"');
  if (at < 0) return 0;
  const start = text.lastIndexOf("\n", at) + 1;
  const end = text.indexOf("\n", at);
  try {
    const row: unknown = JSON.parse(text.slice(start, end < 0 ? undefined : end));
    return isObject(row) && row.type === "system" && row.subtype === "compact_boundary" ? start : 0;
  } catch {
    return 0;
  }
}

function indexOf(rows: readonly Json[]): Map<string, number> {
  const index = new Map<string, number>();
  for (let i = 0; i < rows.length; i += 1) {
    const uuid = rows[i]?.uuid;
    if (typeof uuid === "string" && !index.has(uuid)) index.set(uuid, i);
  }
  return index;
}

function storeOf(entries: unknown[]): SegmentStore {
  return { load: async () => entries, append: async () => {} };
}

/** `recent`: the live reads (the part after the last compaction); `all`: back to the start. */
export type StitchScope = "recent" | "all";

/**
 * `first` (the SDK's answer) with every earlier segment before it: a gap marker at each join of
 * a broken parent link (FB-52) and, with scope `all`, the segment before each compaction
 * boundary (FB-93; the boundary row itself, first of its segment, is the divider; messages the
 * SDK already returned after it, `preservedSegment`, are not repeated). Returns `first` itself
 * when the chain is intact, nothing can be checked, or (scope `recent`) the part before the last
 * compaction is all that is missing.
 */
export async function stitchOrphans(
  first: readonly unknown[],
  text: string | null,
  readSegment: ReadSegment,
  scope: StitchScope = "recent",
): Promise<readonly unknown[]> {
  const head = uuidOf(first[0]);
  if (head === null || text === null) return first;
  const quick = quickRow(text, head);
  if (quick !== undefined) {
    const parent = quick.parentUuid;
    if (typeof parent === "string") {
      if (hasRow(text, parent)) return first;
    } else if (scope === "recent") {
      return first;
    } else {
      const logical = logicalParentOf(quick);
      if (logical === null || !hasRow(text, logical)) return first;
    }
  }

  let from = scope === "recent" ? lastBoundaryStart(text) : 0;
  let rows = parseRows(from > 0 ? text.slice(from) : text);
  let index = indexOf(rows);
  if (from > 0 && !index.has(head)) {
    from = 0;
    rows = parseRows(text);
    index = indexOf(rows);
  }

  let result: readonly unknown[] = first;
  let segment: readonly unknown[] = first;
  const seen = new Set<string>();
  for (const message of first) {
    const uuid = uuidOf(message);
    if (uuid !== null) seen.add(uuid);
  }
  for (let n = 0; n < MAX_SEGMENTS; n += 1) {
    const uuid = uuidOf(segment[0]);
    const at = uuid === null ? undefined : index.get(uuid);
    if (uuid === null || at === undefined) break;
    const row = rows[at];
    const parent = row?.parentUuid;
    let marker: Json | null = null;
    if (typeof parent === "string") {
      if (index.has(parent)) break;
      marker = {
        type: "system",
        subtype: GAP_NOTICE_SUBTYPE,
        uuid: `gap-${uuid}`,
        timestamp: (segment[0] as Json).timestamp ?? row?.timestamp,
        session_id: (segment[0] as Json).session_id,
        parent_tool_use_id: null,
      };
    } else {
      const logical = scope === "all" ? logicalParentOf(row) : null;
      if (logical === null || !index.has(logical)) break;
    }
    let earlier: readonly unknown[];
    try {
      earlier = await readSegment(storeOf(rows.slice(0, at)));
    } catch {
      break;
    }
    const fresh = earlier.filter((message) => {
      const id = uuidOf(message);
      return id === null || !seen.has(id);
    });
    if (fresh.length === 0) break;
    for (const message of fresh) {
      const id = uuidOf(message);
      if (id !== null) seen.add(id);
    }
    result = marker === null ? [...fresh, ...result] : [...fresh, marker, ...result];
    segment = earlier;
  }
  return result;
}
