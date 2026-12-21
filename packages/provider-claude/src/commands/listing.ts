/**
 * FB-24: the short listing process for sessions the hub does not host (PhpStorm, terminal).
 * An Agent SDK `query()` with no prompt (its input never yields) at the session's recorded
 * working directory; `initializationResult().commands` is read and the query closed (about
 * 0.2 s, no model call, `spikes/fb24-probe`). It is a fresh `claude` process started like a
 * hub launch (same binary, clean env, cwd at the project folder; no other session's context).
 *
 * The run loads the project's own settings, so their hooks fire in it. Its session id is
 * chosen by the core and registered in `ListingSessions` before the process starts; hook
 * ingress and poll rows drop everything that carries a registered id, so the run never
 * appears in the roster. Nothing of the list is logged here.
 */
import { randomUUID } from "node:crypto";
import { cleanHostEnv } from "../control/launcher.ts";
import type { RawProjectModels } from "./models.ts";

/** Ids of listing runs; an id stays this long after its run ended (late hooks, a poll row). */
export const LISTING_ID_RETAIN_MS = 5 * 60_000;

export class ListingSessions {
  private readonly ids = new Map<string, number | null>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** Registers a fresh id for a run about to start. */
  register(): string {
    this.prune();
    const id = randomUUID();
    this.ids.set(id, null);
    return id;
  }

  /** The run ended: its id is dropped after `LISTING_ID_RETAIN_MS`. */
  finish(id: string): void {
    if (this.ids.has(id)) this.ids.set(id, this.now() + LISTING_ID_RETAIN_MS);
  }

  /** Whether `id` belongs to a listing run (running, or ended recently). */
  has(id: string | null | undefined): boolean {
    if (typeof id !== "string") return false;
    const until = this.ids.get(id);
    if (until === undefined) return false;
    if (until !== null && until <= this.now()) {
      this.ids.delete(id);
      return false;
    }
    return true;
  }

  get size(): number {
    return this.ids.size;
  }

  private prune(): void {
    const now = this.now();
    for (const [id, until] of this.ids) if (until !== null && until <= now) this.ids.delete(id);
  }
}

/** A poll signal without the rows of listing runs (a run's own process may show in a poll). */
export function withoutListingRows<T extends { kind: string }>(
  signal: T,
  listing: ListingSessions,
): T {
  const poll = signal as unknown as { kind: string; rows?: Array<{ sessionId?: string | null }> };
  if (poll.kind !== "poll" || poll.rows === undefined) return signal;
  return { ...signal, rows: poll.rows.filter((row) => !listing.has(row.sessionId)) };
}

/** Reads the command list of a fresh `claude` at `cwd`; `sessionId` is the registered id. */
export type ListCommands = (
  cwd: string,
  sessionId: string,
  signal: AbortSignal,
  /**
   * FB-95: with the project's own settings (its SessionStart hooks run and its `.mcp.json`
   * servers start). False: the user's settings only, which still list the models and the
   * user's own commands, for a folder the user has not trusted yet.
   */
  full?: boolean,
) => Promise<unknown[]>;

/** The slice of the SDK the listing needs (tests inject a fake). */
export interface ListingSdk {
  query(params: { prompt: AsyncIterable<never>; options: Record<string, unknown> }): {
    initializationResult(): Promise<{ commands?: unknown; models?: unknown }>;
    /** FB-68: `applied` holds the resolved model and effort; optional for older SDKs and fakes. */
    getSettings?(): Promise<{ applied?: unknown }>;
    close(): void;
  };
}

export interface SdkListingOptions {
  claudeBin: string;
  env?: NodeJS.ProcessEnv;
  loadSdk?: () => Promise<ListingSdk>;
  /** FB-68: the run also reports the models and applied settings found at `cwd`. */
  onProject?: (cwd: string, raw: RawProjectModels) => void;
}

export function createSdkListing(options: SdkListingOptions): ListCommands {
  const loadSdk =
    options.loadSdk ??
    (async () => (await import("@anthropic-ai/claude-agent-sdk")) as unknown as ListingSdk);
  return async (cwd, sessionId, signal, full = false) => {
    if (signal.aborted) throw new Error("aborted");
    const sdk = await loadSdk();
    // The timeout may fire while the SDK loads; from here to the abort listener runs synchronously.
    if (signal.aborted) throw new Error("aborted");
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // No prompt: the input never yields, so no turn (and no model call) ever starts.
    const input: AsyncIterable<never> = {
      [Symbol.asyncIterator]: () => ({
        next: () => gate.then(() => ({ done: true as const, value: undefined })),
      }),
    };
    const q = sdk.query({
      prompt: input,
      options: {
        cwd,
        sessionId,
        persistSession: false,
        settingSources: full ? ["user", "project", "local"] : ["user"],
        pathToClaudeCodeExecutable: options.claudeBin,
        env: cleanHostEnv(options.env ?? process.env, cwd),
        stderr: () => {},
      },
    });
    const onAbort = () => q.close();
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      const init = await q.initializationResult();
      // FB-84: an attempt that timed out must not report: its partial list would overwrite a good one.
      if (signal.aborted) throw new Error("aborted");
      if (options.onProject && Array.isArray(init.models)) {
        let applied: unknown;
        try {
          applied = (await q.getSettings?.())?.applied;
        } catch {
          applied = undefined;
        }
        if (signal.aborted) throw new Error("aborted");
        options.onProject(cwd, { models: init.models, applied, full });
      }
      return Array.isArray(init.commands) ? (init.commands as unknown[]) : [];
    } finally {
      signal.removeEventListener("abort", onAbort);
      release();
      q.close();
    }
  };
}
