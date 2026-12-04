/**
 * Controllable transcript readers for unit and contract tests (no SDK, no `~/.claude`): the
 * history reader, a fake of the SDK's session functions behind the real conversation reader,
 * and the recorded `listSessions` and `conversation` fixtures with `$SANDBOX` replaced.
 */
import { readFileSync } from "node:fs";
import type {
  ConversationSdk,
  HistoryEntry,
  TranscriptReader,
} from "../../src/providers/claude/transcript/index.ts";

export const CONVERSATION_FIXTURE = new URL(
  "../../fixtures/claude-2.1.333/conversation/session.json",
  import.meta.url,
);

/** The recorded `conversation/session.json` (raw SDK `SessionMessage`s). */
export interface ConversationFixture {
  claudeVersion: string;
  sdkVersion: string;
  recordedWith: string;
  sessionId: string;
  dir: string;
  messages: Array<Record<string, unknown>>;
  subagents: Array<{ agentId: string; messages: Array<Record<string, unknown>> }>;
}

/** The fixture with `$SANDBOX` and `$HOME` replaced in every string. */
export function loadConversationFixture(
  sandboxRoot = "/sandbox-root",
  home = "/home-root",
): ConversationFixture {
  const text = readFileSync(CONVERSATION_FIXTURE, "utf8");
  return JSON.parse(text, (_key, value) =>
    typeof value === "string"
      ? value.split("$SANDBOX").join(sandboxRoot).split("$HOME").join(home)
      : value,
  ) as ConversationFixture;
}

/** One SDK call the fake saw (every call must carry `dir`). */
export interface ConversationSdkCall {
  fn: "getSessionMessages" | "listSubagents" | "getSubagentMessages";
  sessionId: string;
  agentId?: string;
  dir: string;
  offset?: number;
  limit?: number;
  includeSystemMessages?: boolean;
}

type Raw = Record<string, unknown>;

/**
 * A stand-in for the Agent SDK's session functions (no `~/.claude`): raw messages per session
 * and per subagent, as `getSessionMessages`/`getSubagentMessages` would return them.
 */
export class FakeConversationSdk implements ConversationSdk {
  readonly calls: ConversationSdkCall[] = [];
  readonly sessions = new Map<string, Raw[]>();
  readonly subagents = new Map<string, Map<string, Raw[]>>();
  /** When set, every call throws it. */
  failWith: Error | null = null;
  /** Awaited before each `getSessionMessages` answers (tests hold reads open with it). */
  beforeRead: ((sessionId: string) => Promise<void>) | null = null;

  async getSessionMessages(
    sessionId: string,
    options: { dir: string; includeSystemMessages: boolean; offset?: number },
  ): Promise<readonly unknown[]> {
    this.calls.push({ fn: "getSessionMessages", sessionId, ...options });
    if (this.beforeRead) await this.beforeRead(sessionId);
    if (this.failWith) throw this.failWith;
    return structuredClone((this.sessions.get(sessionId) ?? []).slice(options.offset ?? 0));
  }

  async listSubagents(sessionId: string, options: { dir: string }): Promise<readonly string[]> {
    this.calls.push({ fn: "listSubagents", sessionId, ...options });
    if (this.failWith) throw this.failWith;
    return [...(this.subagents.get(sessionId)?.keys() ?? [])];
  }

  async getSubagentMessages(
    sessionId: string,
    agentId: string,
    options: { dir: string; limit?: number },
  ): Promise<readonly unknown[]> {
    this.calls.push({ fn: "getSubagentMessages", sessionId, agentId, ...options });
    if (this.failWith) throw this.failWith;
    const messages = this.subagents.get(sessionId)?.get(agentId) ?? [];
    return structuredClone(
      options.limit === undefined ? messages : messages.slice(0, options.limit),
    );
  }

  /** Sets a session's messages and its subagents' traces. */
  set(
    sessionId: string,
    messages: Raw[],
    subagents: Array<{ agentId: string; messages: Raw[] }> = [],
  ): void {
    this.sessions.set(sessionId, messages);
    this.subagents.set(sessionId, new Map(subagents.map((s) => [s.agentId, s.messages])));
  }

  /** Appends messages to a session's transcript. */
  append(sessionId: string, ...messages: Raw[]): void {
    this.sessions.set(sessionId, [...(this.sessions.get(sessionId) ?? []), ...messages]);
  }

  /** `getSessionMessages` calls, of one session or all. */
  reads(sessionId?: string): ConversationSdkCall[] {
    return this.calls.filter(
      (call) =>
        call.fn === "getSessionMessages" &&
        (sessionId === undefined || call.sessionId === sessionId),
    );
  }
}

let counter = 0;

function nextUuid(prefix: string): string {
  counter += 1;
  return `${prefix}${String(counter).padStart(7, "0")}-0000-4000-8000-000000000000`;
}

/** A plain SDK user message with string content (a typed prompt). */
export function userMessage(sessionId: string, text: string, extra: Raw = {}): Raw {
  return {
    type: "user",
    uuid: nextUuid("u"),
    session_id: sessionId,
    message: { role: "user", content: text },
    parent_tool_use_id: null,
    parent_agent_id: null,
    timestamp: new Date().toISOString(),
    ...extra,
  };
}

/** An SDK assistant message with the given content blocks. */
export function assistantMessage(sessionId: string, content: unknown[], extra: Raw = {}): Raw {
  return {
    type: "assistant",
    uuid: nextUuid("a"),
    session_id: sessionId,
    message: { role: "assistant", type: "message", content },
    parent_tool_use_id: null,
    parent_agent_id: null,
    timestamp: new Date().toISOString(),
    ...extra,
  };
}

export const LIST_SESSIONS_FIXTURE = new URL(
  "../../fixtures/claude-2.1.333/list-sessions.json",
  import.meta.url,
);

export class FakeTranscriptReader implements TranscriptReader {
  /** Every `dir` asked for, in order. */
  readonly calls: string[] = [];
  /** Entries per dir; an unknown dir lists nothing. */
  readonly byDir = new Map<string, HistoryEntry[]>();
  /** When set, every read throws it. */
  failWith: Error | null = null;

  async listSessions(dir: string): Promise<HistoryEntry[]> {
    this.calls.push(dir);
    if (this.failWith) throw this.failWith;
    return (this.byDir.get(dir) ?? []).map((entry) => ({ ...entry }));
  }

  set(dir: string, entries: HistoryEntry[]): void {
    this.byDir.set(dir, entries);
  }
}

export interface ListSessionsFixture {
  claudeVersion: string;
  sdkVersion: string;
  recordedWith: string;
  /** Raw SDK `SDKSessionInfo` objects per listed dir (`firstPrompt` already dropped). */
  dirs: Array<{ dir: string; sessions: Array<Record<string, unknown>> }>;
}

/** The fixture with `$SANDBOX` replaced by `sandboxRoot` in every string. */
export function loadListSessionsFixture(sandboxRoot: string): ListSessionsFixture {
  const text = readFileSync(LIST_SESSIONS_FIXTURE, "utf8");
  return JSON.parse(text, (_key, value) =>
    typeof value === "string" ? value.split("$SANDBOX").join(sandboxRoot) : value,
  ) as ListSessionsFixture;
}
