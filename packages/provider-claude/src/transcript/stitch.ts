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

/** The `parentUuid` of the row `uuid` when the text names it cheaply, else undefined. */
function quickParent(text: string, uuid: string): string | null | undefined {
  const at = text.indexOf(`"uuid":"${uuid}"`);
  if (at < 0) return undefined;
  const start = text.lastIndexOf("\n", at) + 1;
  const end = text.indexOf("\n", at);
  try {
    const row: unknown = JSON.parse(text.slice(start, end < 0 ? undefined : end));
    if (!isObject(row) || row.uuid !== uuid) return undefined;
    return typeof row.parentUuid === "string" ? row.parentUuid : null;
  } catch {
    return undefined;
  }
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

function storeOf(entries: unknown[]): SegmentStore {
  return { load: async () => entries, append: async () => {} };
}

/**
 * `first` (the SDK's answer) with every earlier segment before it and a gap marker at each
 * join. Returns `first` itself when the chain is intact or nothing can be checked.
 */
export async function stitchOrphans(
  first: readonly unknown[],
  transcriptPath: string | null,
  readSegment: ReadSegment,
): Promise<readonly unknown[]> {
  const head = uuidOf(first[0]);
  if (head === null || transcriptPath === null) return first;
  let text: string;
  try {
    text = await readFile(transcriptPath, "utf8");
  } catch {
    return first;
  }
  const quick = quickParent(text, head);
  if (quick === null) return first;
  if (quick !== undefined && text.includes(`"uuid":"${quick}"`)) return first;

  const rows = parseRows(text);
  const index = new Map<string, number>();
  for (let i = 0; i < rows.length; i += 1) {
    const uuid = rows[i]?.uuid;
    if (typeof uuid === "string" && !index.has(uuid)) index.set(uuid, i);
  }

  let result: readonly unknown[] = first;
  let segment: readonly unknown[] = first;
  for (let n = 0; n < MAX_SEGMENTS; n += 1) {
    const uuid = uuidOf(segment[0]);
    const at = uuid === null ? undefined : index.get(uuid);
    if (uuid === null || at === undefined) break;
    const parent = rows[at]?.parentUuid;
    if (typeof parent !== "string" || index.has(parent)) break;
    let earlier: readonly unknown[];
    try {
      earlier = await readSegment(storeOf(rows.slice(0, at)));
    } catch {
      break;
    }
    if (earlier.length === 0) break;
    const marker: Json = {
      type: "system",
      subtype: GAP_NOTICE_SUBTYPE,
      uuid: `gap-${uuid}`,
      timestamp: (segment[0] as Json).timestamp ?? rows[at]?.timestamp,
      session_id: (segment[0] as Json).session_id,
      parent_tool_use_id: null,
    };
    result = [...earlier, marker, ...result];
    segment = earlier;
  }
  return result;
}
