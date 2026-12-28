/**
 * FB-115: what the plugin last told the core about each session's proposed next message, so that
 * a `session.upsert` goes out only on a change. Memory only; the text is never logged.
 */
import type { SessionSuggestion } from "@agent-hub/contract";

/** Sessions remembered; the oldest is cleared and dropped beyond it. */
export const SUGGESTION_SESSIONS_MAX = 500;

export interface ClaudeSuggestionsOptions {
  /** The outgoing value of a session changed (null: nothing to offer any more). */
  onChange: (sessionId: string, suggestion: SessionSuggestion | null) => void;
  /** Option `promptSuggestions`; off, proposals of hosts launched with it on are dropped. */
  enabled: () => boolean;
}

export class ClaudeSuggestions {
  /** Sessions whose last sent value is not null. */
  private readonly sent = new Map<string, SessionSuggestion>();
  private readonly options: ClaudeSuggestionsOptions;

  constructor(options: ClaudeSuggestionsOptions) {
    this.options = options;
  }

  /** A host's `prompt_suggestion` frame, or null when what it said holds no more. */
  report(sessionId: string, value: SessionSuggestion | null): void {
    const last = this.sent.get(sessionId);
    if (value === null || !this.options.enabled()) {
      if (last === undefined) return;
      this.sent.delete(sessionId);
      this.options.onChange(sessionId, null);
      return;
    }
    if (last?.text === value.text && last.at === value.at) return;
    this.sent.delete(sessionId);
    this.sent.set(sessionId, { text: value.text, at: value.at });
    this.options.onChange(sessionId, { text: value.text, at: value.at });
    while (this.sent.size > SUGGESTION_SESSIONS_MAX) {
      const oldest = this.sent.keys().next().value;
      if (oldest === undefined) break;
      this.sent.delete(oldest);
      this.options.onChange(oldest, null);
    }
  }

  /** The core forgot the session: nothing is sent for it. */
  forget(sessionId: string): void {
    this.sent.delete(sessionId);
  }
}
