/**
 * The history part of `providers/claude/transcript` (AD-7, AD-26): Claude Code's session list for one
 * directory, read in-process through the Agent SDK's `listSessions` (no CLI spawn). It is the
 * only place the hub calls the SDK for history, and it always passes `dir`, so it never reads
 * other projects' session metadata.
 *
 * Only metadata leaves this module: `sessionId`, a title (`customTitle`, else `summary`,
 * trimmed and cut to 200 characters), times, `gitBranch` and `cwd`. `firstPrompt` is never
 * read (AD-18). The SDK is imported lazily on the first read, so a core that nobody asks for
 * history never loads it.
 */
import { isAbsolute } from "node:path";
import type { HistoryEntry, TranscriptReader } from "./types.ts";

export type { HistoryEntry, TranscriptReader };

/** Title length cap (arch-epic Field lists). */
export const HISTORY_TITLE_MAX = 200;

/** The SDK call this adapter needs; its options always carry `dir`. */
export type ListSessionsFn = (options: {
  dir: string;
  /** SDK default: true (one `git worktree list` per call). */
  includeWorktrees?: boolean;
  limit?: number;
}) => Promise<readonly unknown[]>;

function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function time(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** One title source: trimmed, empty → null, cut to 200 characters. */
export function titleText(value: unknown): string | null {
  const trimmed = text(value);
  return trimmed === null ? null : trimmed.slice(0, HISTORY_TITLE_MAX);
}

/** `customTitle`, else `summary`; trimmed, empty → null, cut to 200 characters. */
export function historyTitle(customTitle: unknown, summary: unknown): string | null {
  const title = text(customTitle) ?? text(summary);
  return title === null ? null : title.slice(0, HISTORY_TITLE_MAX);
}

/**
 * Maps one SDK `SDKSessionInfo` to a `HistoryEntry`, reading the named fields only (never
 * `firstPrompt`). An entry without a `sessionId` or `lastModified` is dropped (null).
 */
export function toHistoryEntry(info: unknown): HistoryEntry | null {
  if (info === null || typeof info !== "object") return null;
  const source = info as Record<string, unknown>;
  const sessionId = text(source.sessionId);
  const lastModified = time(source.lastModified);
  if (sessionId === null || lastModified === null) return null;
  return {
    sessionId,
    title: historyTitle(source.customTitle, source.summary),
    customTitle: titleText(source.customTitle),
    summary: titleText(source.summary),
    lastModified,
    createdAt: time(source.createdAt),
    gitBranch: text(source.gitBranch),
    cwd: text(source.cwd),
  };
}

/** Loads the SDK's `listSessions` on first use (one shared import). */
function lazySdkListSessions(): ListSessionsFn {
  let loaded: Promise<ListSessionsFn> | null = null;
  return async (options) => {
    loaded ??= import("@anthropic-ai/claude-agent-sdk").then(
      (sdk) => sdk.listSessions as unknown as ListSessionsFn,
    );
    const listSessions = await loaded.catch((error: unknown) => {
      loaded = null;
      throw error;
    });
    return listSessions(options);
  };
}

/** Bounds of `sessionKeys`: names per item and name length. */
export const SESSION_KEYS_MAX = 64;
export const SESSION_KEY_NAME_MAX = 64;

/**
 * Doctor's SDK check (AD-35): `listSessions({dir, limit: 1})` and the first item's top-level
 * key names (sorted, at most 64 names of 1–64 characters), or null when the list is empty.
 * Values (titles, prompts, paths) are never read. `dir` must be an absolute path.
 */
export async function sessionKeys(
  dir: string,
  listSessions: ListSessionsFn = lazySdkListSessions(),
): Promise<string[] | null> {
  if (typeof dir !== "string" || dir.length === 0 || !isAbsolute(dir)) {
    throw new TypeError("listSessions needs an absolute dir");
  }
  // No worktrees: a session of a worktree outside the root is another place on disk (the
  // project history rule of 2026-12-01), and listing them costs a `git worktree list`.
  const infos = await listSessions({ dir, includeWorktrees: false, limit: 1 });
  const first = infos[0];
  if (first === undefined) return null;
  if (first === null || typeof first !== "object") return [];
  return Object.keys(first)
    .filter((key) => key.length > 0 && key.length <= SESSION_KEY_NAME_MAX)
    .sort()
    .slice(0, SESSION_KEYS_MAX);
}

/**
 * The SDK-backed reader: `listSessions({dir, includeWorktrees: true})` per call. `dir` must
 * be an absolute path (a registered root or a stored session `cwd` under it).
 */
export function createSdkTranscriptReader(
  listSessions: ListSessionsFn = lazySdkListSessions(),
): TranscriptReader {
  return {
    async listSessions(dir: string): Promise<HistoryEntry[]> {
      if (typeof dir !== "string" || dir.length === 0 || !isAbsolute(dir)) {
        throw new TypeError("listSessions needs an absolute dir");
      }
      const infos = await listSessions({ dir, includeWorktrees: true });
      const entries: HistoryEntry[] = [];
      for (const info of infos) {
        const entry = toHistoryEntry(info);
        if (entry) entries.push(entry);
      }
      return entries;
    },
  };
}

/**
 * The sessions of several directories (FB-94: a project's root and the folders sessions ran in),
 * each once (the latest change wins), with the directory that listed it when the SDK reports no
 * `cwd`. Fails when any directory cannot be listed.
 */
export async function listSessionsIn(
  reader: TranscriptReader,
  dirs: readonly string[],
): Promise<Array<HistoryEntry & { cwd: string }>> {
  const lists = await Promise.all(dirs.map((dir) => reader.listSessions(dir)));
  const byId = new Map<string, HistoryEntry & { cwd: string }>();
  lists.forEach((entries, index) => {
    const dir = dirs[index] ?? "";
    for (const entry of entries) {
      const seen = byId.get(entry.sessionId);
      if (!seen || entry.lastModified > seen.lastModified) {
        byId.set(entry.sessionId, { ...entry, cwd: entry.cwd ?? dir });
      }
    }
  });
  return [...byId.values()];
}
