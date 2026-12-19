/**
 * FB-49 P14: whose `conversation.watch` a watched conversation belongs to. The provider is
 * resolved by the roster, then by the session id's prefix, then the default provider; the router
 * remembers where each note went, so a session that enters the roster later (or whose provider
 * resolves differently) moves its watch: the old provider is told to stop and nobody else keeps
 * a timer for it.
 */
export interface WatchRouterOptions {
  /** The provider a session's conversation is read from, now. */
  resolve: (sessionId: string) => string;
  /** Sends `conversation.watch` to a provider (its own id of the session is the caller's work). */
  note: (provider: string, sessionId: string, on: boolean) => void;
}

export class WatchRouter {
  private readonly options: WatchRouterOptions;
  private readonly watchedBy = new Map<string, string>();

  constructor(options: WatchRouterOptions) {
    this.options = options;
  }

  /** The hub's watch note of a session. */
  watch(sessionId: string, on: boolean): void {
    const provider = this.options.resolve(sessionId);
    const was = this.watchedBy.get(sessionId);
    if (on) this.watchedBy.set(sessionId, provider);
    else this.watchedBy.delete(sessionId);
    if (was !== undefined && was !== provider) this.options.note(was, sessionId, false);
    this.options.note(provider, sessionId, on);
  }

  /** The roster changed: moves the watch of every session whose provider now resolves differently. */
  reresolve(): void {
    for (const [sessionId, was] of [...this.watchedBy]) {
      const now = this.options.resolve(sessionId);
      if (now === was) continue;
      this.watchedBy.set(sessionId, now);
      this.options.note(was, sessionId, false);
      this.options.note(now, sessionId, true);
    }
  }

  /** The provider a watched session's note went to, if it is watched. */
  providerOf(sessionId: string): string | undefined {
    return this.watchedBy.get(sessionId);
  }
}
