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
 *
 * FB-113: Claude Code sometimes names in `logicalParentUuid` a row it never wrote, although every
 * earlier row is in the file. The rows before a boundary are therefore read whether or not that
 * row exists. Where the start still cannot be read, the reader says so.
 */
import { readdirSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { TranscriptState } from "./types.ts";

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

const isAbsent = (error: unknown): boolean => {
  const code = (error as { code?: unknown }).code;
  return code === "ENOENT" || code === "ENOTDIR";
};

/**
 * FB-113: what is known of a session's transcript when the SDK found no messages. Looks where
 * `locateTranscript` looks, but an error that is not "no such file" never reads as absence.
 */
export async function transcriptState(
  root: string,
  sessionId: string,
  dir: string,
): Promise<TranscriptState> {
  if (!SAFE_ID.test(sessionId)) return "unreadable";
  const name = `${sessionId}.jsonl`;
  let folders: string[];
  try {
    folders = readdirSync(root);
  } catch (error) {
    return isAbsent(error) ? "missing" : "unreadable";
  }
  let found: string | null = null;
  for (const folder of [projectFolderName(dir), ...folders]) {
    const candidate = join(root, folder, name);
    try {
      if (statSync(candidate).isFile()) {
        found = candidate;
        break;
      }
      return "unreadable";
    } catch (error) {
      if (!isAbsent(error)) return "unreadable";
    }
  }
  if (found === null) return "missing";
  const text = await readTranscriptText(found);
  // Messages the SDK did not return are a failed read, not an empty conversation.
  return text === null || conversationBefore(text, text.length) ? "unreadable" : "empty";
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

/** Claude Code's `compact_boundary` row: the start of a part after a compaction (FB-93). */
function isBoundary(row: Json | undefined): boolean {
  return row !== undefined && row.type === "system" && row.subtype === "compact_boundary";
}

const CONVERSATION_ROW = /"type":"(?:user|assistant)"/;

/**
 * Whether a message of the conversation was written before offset `end` of the file. Reads from
 * the start and stops at the first one, which is near the top.
 */
function conversationBefore(text: string, end: number): boolean {
  for (let start = 0; start < end; ) {
    const next = text.indexOf("\n", start);
    const stop = next < 0 || next > end ? end : next;
    const line = text.slice(start, stop);
    start = stop + 1;
    if (!CONVERSATION_ROW.test(line)) continue;
    try {
      const row: unknown = JSON.parse(line);
      if (
        isObject(row) &&
        (row.type === "user" || row.type === "assistant") &&
        row.isSidechain !== true &&
        row.isMeta !== true
      ) {
        return true;
      }
    } catch {
      // a partial line
    }
  }
  return false;
}

/** Where the row `uuid` names starts in the file, or -1. */
function rowStart(text: string, uuid: string): number {
  const at = find(text, `"uuid":"${uuid}"`);
  return at < 0 ? -1 : text.lastIndexOf("\n", at) + 1;
}

/**
 * FB-93: the SDK drops `subtype` from a system message, so the boundary of a compaction reads
 * as an anonymous notice. Gives every subtype-less system message of `messages` its row's
 * subtype when that row is a `compact_boundary` (one indexed line per system message). For a
 * boundary that is the first message it says whether messages were written before it (`earlier`,
 * FB-113: whatever its logical parent) or none were (`missing`: what came before the compaction
 * is not there). Returns the same array when nothing changed.
 */
export function markBoundaries(
  messages: readonly unknown[],
  text: string | null,
): { messages: readonly unknown[]; earlier: boolean; missing: boolean } {
  const anonymous = (message: unknown): boolean =>
    isObject(message) && message.type === "system" && message.subtype === undefined;
  if (text === null || !messages.some(anonymous)) {
    return { messages, earlier: false, missing: false };
  }
  let changed = false;
  let earlier = false;
  let missing = false;
  const out = messages.map((message, index) => {
    if (!isObject(message) || !anonymous(message)) return message;
    const uuid = uuidOf(message);
    const row = uuid === null ? undefined : quickRow(text, uuid);
    if (row?.subtype !== "compact_boundary") return message;
    changed = true;
    if (index === 0) {
      earlier = conversationBefore(text, rowStart(text, uuid as string));
      missing = !earlier;
    }
    return { ...message, subtype: "compact_boundary" };
  });
  return { messages: changed ? out : messages, earlier, missing };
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
 * compaction is all that is missing. FB-113: `report.lost` is set when a part that should be
 * there could not be read.
 */
export async function stitchOrphans(
  first: readonly unknown[],
  text: string | null,
  readSegment: ReadSegment,
  scope: StitchScope = "recent",
  report: { lost?: boolean } = {},
): Promise<readonly unknown[]> {
  const head = uuidOf(first[0]);
  if (head === null || text === null) return first;
  const quick = quickRow(text, head);
  if (quick !== undefined) {
    const parent = quick.parentUuid;
    if (typeof parent === "string") {
      if (hasRow(text, parent)) return first;
    } else if (scope === "recent" || !isBoundary(quick)) {
      return first;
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
  for (let n = 0; n <= MAX_SEGMENTS; n += 1) {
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
    } else if (scope !== "all" || !isBoundary(row)) {
      break;
    } else if (!rows.slice(0, at).some((r) => r.type === "user" || r.type === "assistant")) {
      // Nothing was written before this boundary: `markBoundaries` says so.
      break;
    }
    if (n === MAX_SEGMENTS) {
      report.lost = true;
      break;
    }
    let earlier: readonly unknown[];
    try {
      earlier = await readSegment(storeOf(rows.slice(0, at)));
    } catch {
      report.lost = true;
      break;
    }
    if (earlier.length === 0) {
      // In scope `recent` the rows before the last compaction were not looked at.
      if (!(from > 0 && conversationBefore(text, from))) report.lost = true;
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
