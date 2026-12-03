/**
 * AD-50 matching: the `PermissionRequest` of a hook has no `tool_use_id`, so the hub pairs it
 * with the latest `PreToolUse` of the same agent, prompt, tool and input hash that is neither
 * closed nor already matched. Only metadata is kept here (ids, names, the hash): never the
 * tool input (AD-18).
 */

/** What identifies one tool call across `PreToolUse` and `PermissionRequest`. */
export interface CallKey {
  agentId: string | null;
  promptId: string | null;
  toolName: string;
  /** SHA-256 of the canonical `tool_input`; null when the payload had none. */
  sha: string | null;
}

export interface Candidate extends CallKey {
  toolUseId: string;
  /** A `PostToolUse`, `PostToolUseFailure` or `PermissionDenied` with this id arrived. */
  closed: boolean;
  /** A request took this id. */
  matched: boolean;
  /** Receive time (wall ms), for the age bound. */
  wall: number;
}

/** Candidates kept per session, and the longest they are kept. */
export const CANDIDATES_MAX = 32;
export const CANDIDATE_MAX_AGE_MS = 10 * 60_000;

/**
 * Two calls are the same when agent and tool are equal and neither the prompt id nor the hash
 * differs (a side that lacks one cannot contradict it).
 */
export function sameCall(a: CallKey, b: CallKey): boolean {
  if (a.agentId !== b.agentId || a.toolName !== b.toolName) return false;
  if (a.promptId !== null && b.promptId !== null && a.promptId !== b.promptId) return false;
  if (a.sha !== null && b.sha !== null && a.sha !== b.sha) return false;
  return true;
}

export class Candidates {
  private readonly bySession = new Map<string, Candidate[]>();

  add(sessionId: string, candidate: Candidate): void {
    const list = (this.bySession.get(sessionId) ?? []).filter(
      (item) => candidate.wall - item.wall <= CANDIDATE_MAX_AGE_MS,
    );
    list.push(candidate);
    while (list.length > CANDIDATES_MAX) list.shift();
    this.bySession.set(sessionId, list);
  }

  /** The latest candidate of that call that is not closed and not matched. */
  find(sessionId: string, key: CallKey): Candidate | undefined {
    const list = this.bySession.get(sessionId);
    if (!list) return undefined;
    for (let index = list.length - 1; index >= 0; index -= 1) {
      const item = list[index];
      if (item && !item.closed && !item.matched && sameCall(item, key)) return item;
    }
    return undefined;
  }

  get(sessionId: string, toolUseId: string): Candidate | undefined {
    return this.bySession.get(sessionId)?.find((item) => item.toolUseId === toolUseId);
  }

  /** The tool of the session's latest `PreToolUse`, or null. */
  lastToolName(sessionId: string): string | null {
    const list = this.bySession.get(sessionId);
    return list && list.length > 0 ? (list[list.length - 1]?.toolName ?? null) : null;
  }

  forget(sessionId: string): void {
    this.bySession.delete(sessionId);
  }
}
