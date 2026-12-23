/** Types and one helper of the transcript readers (FB-15; FB-94: the plugin's own again). */
import type { ConversationItem } from "@agent-hub/contract";
import type { HubRecords } from "@agent-hub/contract/provider/v2";

/** One session of a directory, as the hub may keep it. Times are epoch ms. */
export interface HistoryEntry {
  sessionId: string;
  /** `customTitle`, else `summary`; the history join reads `customTitle` and `summary` instead. */
  title: string | null;
  /** SDK `customTitle` (FB-5): trimmed, cut to 200; never `firstPrompt`. */
  customTitle: string | null;
  /** SDK `summary` (FB-5): trimmed, cut to 200. */
  summary: string | null;
  /** The transcript's last change. */
  lastModified: number;
  createdAt: number | null;
  gitBranch: string | null;
  /** The session's working directory, when the SDK reports it. */
  cwd: string | null;
}

/** Reads the session list of exactly one directory (its git worktrees included). */
export interface TranscriptReader {
  listSessions(dir: string): Promise<HistoryEntry[]>;
}

/** One SDK message mapped: its uuid, its content block count and its items (one per block). */
export interface MappedMessage {
  uuid: string;
  blocks: number;
  items: ConversationItem[];
  /**
   * FB-93, on the first message of a read of the recent part only: the session has an earlier
   * part before a context compaction that this read did not include (`scope: "all"` does).
   */
  earlier?: true;
  /**
   * FB-113, on the first message of a whole or recent read: something was written before it that
   * cannot be read.
   */
  missing?: true;
}

/** FB-113: why the SDK answered `[]` for a session: see `ConversationReader.transcript`. */
export type TranscriptState = "missing" | "empty" | "unreadable";

/** Reads one session's conversation (or one subagent's trace), mapped. Never stores content. */
export interface ConversationReader {
  /**
   * The session's messages from `offset` (default 0), mapped. `[]` when the SDK finds no
   * transcript (or nothing at that offset); throws when the SDK read fails. `scope` (FB-93,
   * default `recent`): `all` also reads the part before each context compaction (a whole read,
   * no `offset`); `recent` never touches it. `hub` (FB-94): what only the hub knows about the
   * session; without it nothing is marked as sent from the hub.
   */
  read(
    sessionId: string,
    dir: string,
    options?: { offset?: number; scope?: "recent" | "all"; hub?: HubRecords },
  ): Promise<MappedMessage[]>;
  /**
   * FB-113, after a read that answered `[]`: `missing` only when it is certain that no transcript
   * file of the session exists; `empty` for a readable file without a conversation; `unreadable`
   * for everything else. A reader that cannot tell leaves it out.
   */
  transcript?(sessionId: string, dir: string): Promise<TranscriptState>;
  /** The session's subagent ids. */
  listSubagents(sessionId: string, dir: string): Promise<string[]>;
  /** One subagent's trace, mapped with its `agentId`. */
  readSubagent(sessionId: string, agentId: string, dir: string): Promise<MappedMessage[]>;
}

/** The items of mapped messages, in order. */
export function flatItems(mapped: readonly MappedMessage[]): ConversationItem[] {
  return mapped.flatMap((message) => message.items);
}
