/**
 * A controllable transcript reader for unit and contract tests (no SDK, no `~/.claude`), and
 * the recorded `listSessions` fixture with `$SANDBOX` replaced by a test root.
 */
import { readFileSync } from "node:fs";
import type { HistoryEntry, TranscriptReader } from "../../src/adapters/transcript/index.ts";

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
