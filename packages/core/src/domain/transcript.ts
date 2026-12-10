/**
 * Types and one helper the generic readers (history, conversation, artifacts) share with
 * the provider that reads transcripts (FB-15). Moved unchanged from `providers/claude/transcript`.
 */
import type { ConversationItem } from "@agent-hub/contract";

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
}

/** Reads one session's conversation (or one subagent's trace), mapped. Never stores content. */
export interface ConversationReader {
  /**
   * The session's messages from `offset` (default 0), mapped. `[]` when the SDK finds no
   * transcript (or nothing at that offset); throws when the SDK read fails.
   */
  read(sessionId: string, dir: string, options?: { offset?: number }): Promise<MappedMessage[]>;
  /** The session's subagent ids. */
  listSubagents(sessionId: string, dir: string): Promise<string[]>;
  /** One subagent's trace, mapped with its `agentId`. */
  readSubagent(sessionId: string, agentId: string, dir: string): Promise<MappedMessage[]>;
}

/** The items of mapped messages, in order. */
export function flatItems(mapped: readonly MappedMessage[]): ConversationItem[] {
  return mapped.flatMap((message) => message.items);
}
