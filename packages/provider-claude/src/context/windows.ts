/**
 * FB-49 P11: the context window per model, learned from hosted sessions' `getContextUsage()`
 * (`maxTokens`, the auto-compact window Claude Code fills against). A transcript estimate divides
 * by it; an unknown model has none and shows nothing. Kept in plugin storage (`contextWindows`).
 */

export const CONTEXT_WINDOWS_MAX = 32;

/** The model id without a `[1m]`-style suffix. */
export function windowKey(model: string): string {
  return model.replace(/\[[^\]]*\]$/, "");
}

export class ContextWindows {
  private readonly map = new Map<string, number>();

  /** Records the window; true when the stored value changed. Oldest models drop beyond 32. */
  learn(model: string, tokens: number): boolean {
    if (!Number.isInteger(tokens) || tokens <= 0) return false;
    const key = windowKey(model);
    if (key === "") return false;
    if (this.map.get(key) === tokens) return false;
    this.map.delete(key);
    this.map.set(key, tokens);
    while (this.map.size > CONTEXT_WINDOWS_MAX) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
    return true;
  }

  get(model: string): number | null {
    return this.map.get(windowKey(model)) ?? null;
  }

  /** Adopts a stored value (`toJSON()` output, oldest first); malformed entries are ignored. */
  restore(stored: unknown): void {
    this.map.clear();
    if (!Array.isArray(stored)) return;
    for (const entry of stored) {
      if (!Array.isArray(entry) || entry.length !== 2) continue;
      const [model, tokens] = entry as [unknown, unknown];
      if (typeof model === "string" && typeof tokens === "number") this.learn(model, tokens);
    }
  }

  /** `[[model, tokens], …]`, oldest first. */
  toJSON(): Array<[string, number]> {
    return [...this.map.entries()];
  }
}
