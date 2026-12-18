/**
 * The Claude plugin's change source for live conversations (FB-49 P5, R1/AD-38 moved out of the
 * core's hub): while the core watches a session (`conversation.watch{on: true}`) the plugin
 * emits `conversation.changed` when a hook of that session was admitted, when its validated
 * `transcript_path` changes on disk (`fs.watch`), and as a safety net when nothing else did for
 * `safetyPollMs`. The core debounces and reads with `conversation.page{after}`; a nudge carries
 * no content. `transcript_path`s stay in this object's memory (never logged, never sent).
 */
import { type FSWatcher, watch as fsWatch } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, normalize, sep, win32 } from "node:path";
import type { Logger } from "@agent-hub/core/internal/log";
import { createPaths } from "@agent-hub/platform/paths";

/** Remembered `transcript_path`s (sessions seen in hooks, not yet watched). */
const PATH_MEMORY = 512;

export interface WatchHandle {
  /** True once closed (a rename or error closes it); `arm` then watches again. */
  readonly closed: boolean;
  close(): void;
}

export type WatchFile = (path: string, onChange: () => void) => WatchHandle;

/**
 * `fs.watch` on the transcript file. A `rename` (the file was moved or replaced) triggers a
 * nudge and closes the handle; an error closes it. The next hook re-arms a closed handle.
 */
export const watchTranscriptFile: WatchFile = (path, onChange) => {
  const watcher: FSWatcher = fsWatch(path, { persistent: false });
  const handle = { closed: false, close: () => {} };
  handle.close = () => {
    if (handle.closed) return;
    handle.closed = true;
    watcher.close();
  };
  watcher.on("change", (eventType) => {
    onChange();
    if (eventType === "rename") handle.close();
  });
  watcher.on("error", () => handle.close());
  return handle;
};

/** Claude Code's transcript root: `$CLAUDE_CONFIG_DIR/projects`, else `~/.claude/projects`. */
export function defaultTranscriptRoot(env: NodeJS.ProcessEnv = process.env): string {
  const config = env.CLAUDE_CONFIG_DIR;
  return join(config && isAbsolute(config) ? config : join(homedir(), ".claude"), "projects");
}

/**
 * A hook's `transcript_path` when it can be watched: absolute, normalized, named
 * `<sessionId>.jsonl` and under `root`. Anything else is ignored (the safety poll still runs).
 */
export function validTranscriptPath(
  path: string | null | undefined,
  sessionId: string,
  root: string,
  platform: string = process.platform,
): string | null {
  // win32: the win32 path rules, case-insensitive either-separator containment (the platform
  // package); elsewhere the plain POSIX checks, byte for byte as before.
  const m = platform === "win32" ? win32 : { isAbsolute, normalize, basename };
  if (typeof path !== "string" || !m.isAbsolute(path) || m.normalize(path) !== path) return null;
  if (m.basename(path) !== `${sessionId}.jsonl`) return null;
  if (platform === "win32") return createPaths({ platform }).isUnder(path, root) ? path : null;
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
  return path.startsWith(prefix) ? path : null;
}

export interface ConversationWatcherOptions {
  /** Sends one `conversation.changed` for the session (a no-op until the plugin can emit). */
  emit: (sessionId: string) => void;
  transcriptRoot?: string;
  watchFile?: WatchFile;
  /** Default 5000 ms. */
  safetyPollMs?: number;
  log?: Logger;
}

interface Watched {
  watcher: WatchHandle | null;
  path: string | null;
  /** A nudge went out since the last poll tick. */
  nudged: boolean;
  poll: NodeJS.Timeout;
}

export class ConversationWatcher {
  private readonly options: ConversationWatcherOptions;
  private readonly root: string;
  private readonly watched = new Map<string, Watched>();
  /** Last valid `transcript_path` per session from hooks (memory only, bounded). */
  private readonly paths = new Map<string, string>();
  private stopped = false;

  constructor(options: ConversationWatcherOptions) {
    this.options = options;
    this.root = options.transcriptRoot ?? defaultTranscriptRoot();
  }

  /**
   * A hook (or host activity) of `sessionId` was admitted: remember its `transcript_path` (when
   * valid) and, while the session is watched, arm the file watcher and nudge the core.
   */
  notify(sessionId: string, transcriptPath?: string | null): void {
    if (this.stopped) return;
    const path = validTranscriptPath(transcriptPath, sessionId, this.root);
    if (path !== null) this.remember(sessionId, path);
    const entry = this.watched.get(sessionId);
    if (!entry) return;
    if (path !== null) this.arm(sessionId, entry, path);
    this.nudge(sessionId, entry);
  }

  /** `conversation.watch`: start or stop emitting for one session. */
  watch(sessionId: string, on: boolean): void {
    if (this.stopped) return;
    const existing = this.watched.get(sessionId);
    if (!on) {
      if (existing) this.release(sessionId, existing);
      return;
    }
    if (existing) return;
    const entry: Watched = {
      watcher: null,
      path: null,
      nudged: false,
      poll: setInterval(() => this.tick(sessionId), this.options.safetyPollMs ?? 5000),
    };
    entry.poll.unref?.();
    this.watched.set(sessionId, entry);
    const path = this.paths.get(sessionId);
    if (path !== undefined) this.arm(sessionId, entry, path);
  }

  stop(): void {
    this.stopped = true;
    for (const [sessionId, entry] of [...this.watched.entries()]) this.release(sessionId, entry);
  }

  /** Watched sessions (tests and diagnostics). */
  watchedSessions(): string[] {
    return [...this.watched.keys()];
  }

  /** Whether a transcript watcher is armed for the session. */
  isWatching(sessionId: string): boolean {
    return this.watched.get(sessionId)?.watcher != null;
  }

  private release(sessionId: string, entry: Watched): void {
    clearInterval(entry.poll);
    entry.watcher?.close();
    this.watched.delete(sessionId);
  }

  private tick(sessionId: string): void {
    const entry = this.watched.get(sessionId);
    if (!entry) return;
    const nudgedMeanwhile = entry.nudged;
    entry.nudged = false;
    if (!nudgedMeanwhile) this.options.emit(sessionId);
  }

  private nudge(sessionId: string, entry: Watched): void {
    entry.nudged = true;
    this.options.emit(sessionId);
  }

  private remember(sessionId: string, path: string): void {
    this.paths.delete(sessionId);
    this.paths.set(sessionId, path);
    while (this.paths.size > PATH_MEMORY) {
      const oldest = this.paths.keys().next().value;
      if (oldest === undefined) break;
      this.paths.delete(oldest);
    }
  }

  private arm(sessionId: string, entry: Watched, path: string): void {
    if (entry.watcher && !entry.watcher.closed && entry.path === path) return;
    entry.watcher?.close();
    entry.watcher = null;
    entry.path = path;
    try {
      const watchFile = this.options.watchFile ?? watchTranscriptFile;
      entry.watcher = watchFile(path, () => this.nudge(sessionId, entry));
    } catch (error) {
      this.options.log?.debug("conversation_watch_failed", {
        sessionId,
        code: String((error as NodeJS.ErrnoException | null)?.code ?? "unknown"),
      });
    }
  }
}
