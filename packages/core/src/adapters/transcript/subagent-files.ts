/**
 * `SubagentFiles` (E04 AD-61, AD-70): the subagent trace files Claude Code writes next to the
 * session transcript, the one raw read AD-7 allows outside the SDK:
 *
 *   <dirname(transcript_path)>/<session_id>/subagents/agent-<agent_id>.jsonl      (stat only)
 *   <dirname(transcript_path)>/<session_id>/subagents/agent-<agent_id>.meta.json  (3 keys read)
 *
 * Verified on Claude Code 2.1.334 (spikes/e04-probe, README row 4). Only this adapter reads
 * them. Of `meta.json` the core keeps `toolUseId`, `requestShape` and `finished`, plus the
 * names of its top-level keys for doctor's census; `description` and every other value are
 * dropped here (AD-18). The trace itself is never read: its size is the only thing taken.
 */
import { readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

/** Identifies one subagent's files; `transcriptPath` is the session's main transcript. */
export interface SubagentRef {
  transcriptPath: string;
  sessionId: string;
  agentId: string;
}

/** What the core takes from one `meta.json`. */
export interface SubagentMeta {
  /** The parent's `Agent` call `tool_use_id`, or null when absent or not a string. */
  toolUseId: string | null;
  /** `foreground` or `background`, or null when absent or another value. */
  requestShape: "foreground" | "background" | null;
  /** `finished: true` is present once the subagent ended. */
  finished: boolean;
  /** Top-level key names, bounded (names only, for doctor's census). */
  keys: string[];
}

export interface SubagentFiles {
  /** The `meta.json` path, or null when an id would leave the `subagents` folder. */
  metaPath(ref: SubagentRef): string | null;
  /** The parsed `meta.json`, or null when missing, unreadable, too large or not an object. */
  readMeta(ref: SubagentRef): SubagentMeta | null;
  /** The trace file's size in bytes (`stat` only), or null when it does not exist. */
  traceSize(ref: SubagentRef): number | null;
}

/** A `meta.json` above this is not read (the real one is a few hundred bytes). */
export const META_MAX_BYTES = 256 * 1024;
const META_KEYS_MAX = 100;
const META_KEY_NAME_MAX = 64;
const TOOL_USE_ID_MAX = 128;

/** Ids Claude Code uses are `[A-Za-z0-9_-]`; anything else cannot be a file name here. */
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

function folderOf(ref: SubagentRef): string | null {
  if (!SAFE_ID.test(ref.sessionId) || !SAFE_ID.test(ref.agentId)) return null;
  if (ref.transcriptPath.length === 0) return null;
  return join(dirname(ref.transcriptPath), ref.sessionId, "subagents");
}

/** Parses a `meta.json` body into `SubagentMeta`, or null when it is not an object. */
export function parseSubagentMeta(text: string): SubagentMeta | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const body = raw as Record<string, unknown>;
  const toolUseId = body.toolUseId;
  const shape = body.requestShape;
  return {
    toolUseId:
      typeof toolUseId === "string" && toolUseId.length > 0 && toolUseId.length <= TOOL_USE_ID_MAX
        ? toolUseId
        : null,
    requestShape: shape === "foreground" || shape === "background" ? shape : null,
    finished: body.finished === true,
    keys: Object.keys(body)
      .filter((key) => key.length > 0 && key.length <= META_KEY_NAME_MAX)
      .slice(0, META_KEYS_MAX),
  };
}

export function createSubagentFiles(): SubagentFiles {
  return {
    metaPath(ref) {
      const folder = folderOf(ref);
      return folder === null ? null : join(folder, `agent-${ref.agentId}.meta.json`);
    },
    readMeta(ref) {
      const path = this.metaPath(ref);
      if (path === null) return null;
      try {
        if (statSync(path).size > META_MAX_BYTES) return null;
        return parseSubagentMeta(readFileSync(path, "utf8"));
      } catch {
        return null;
      }
    },
    traceSize(ref) {
      const folder = folderOf(ref);
      if (folder === null) return null;
      try {
        return statSync(join(folder, `agent-${ref.agentId}.jsonl`)).size;
      } catch {
        return null;
      }
    },
  };
}
