/**
 * The `no-hooks` notice rule (a deferred defect of FB-49 P10): the core has evidence that Claude
 * Code's hooks do not reach it only when THIS process saw a live session turn busy through the
 * poll (`claude agents --json`) while none of its hooks arrived from `LOOKBACK_MS` before that
 * poll until `WAIT_MS` after it. A turn always starts with `UserPromptSubmit`, so a long tool
 * inside a turn that did send a hook is no evidence, and an idle session is silent for good
 * reason, so silence alone proves nothing.
 *
 * Not evidence (the caller keeps these out): a session already busy at the core's start or when
 * first seen (no earlier idle poll of this process), one that became busy through a hook, one
 * that is gone or not live, a hub-hosted session, one inside an ignored folder (its hooks are
 * dropped on purpose). Sleep: the window is restarted on wake (`reset`).
 *
 * Pure: times are monotonic milliseconds handed in by the caller; no timers. The caller
 * evaluates on every successful poll. State is in memory only.
 */

/** A hook this recent before the poll's moment explains the busy state. */
export const HOOK_GAP_LOOKBACK_MS = 60_000;
/** The wait after the poll's moment for the hook that should have come. */
export const HOOK_GAP_WAIT_MS = 10 * 60_000;

export class HookGapWatch {
  /** Last poll verdict per session: true busy, false not busy; absent: not seen by this process. */
  private readonly polledBusy = new Map<string, boolean>();
  private readonly lastHook = new Map<string, number>();
  /** Sessions that turned busy through the poll, with the end of their wait. */
  private readonly pending = new Map<string, number>();
  /** Sessions whose wait ended with no hook: the evidence. */
  private readonly evidence = new Set<string>();
  private active = false;

  private readonly onChange: (active: boolean) => void;

  constructor(onChange: (active: boolean) => void) {
    this.onChange = onChange;
  }

  /** True while at least one session is evidence. */
  get isActive(): boolean {
    return this.active;
  }

  /**
   * One live session's row of a successful poll. `becameBusy`: the session's own state was not
   * busy before this poll and the poll moved it to busy (the caller decides; a hook never does).
   * `at` is the poll's start.
   */
  polled(sessionId: string, busy: boolean, becameBusy: boolean, at: number): void {
    const before = this.polledBusy.get(sessionId);
    this.polledBusy.set(sessionId, busy);
    if (!becameBusy || before !== false) return;
    if (this.pending.has(sessionId) || this.evidence.has(sessionId)) return;
    const hook = this.lastHook.get(sessionId);
    if (hook !== undefined && at - hook <= HOOK_GAP_LOOKBACK_MS) return;
    this.pending.set(sessionId, at + HOOK_GAP_WAIT_MS);
  }

  /** An admitted hook of a session: the wait is over, evidence of that session is void. */
  hook(sessionId: string, at: number): void {
    this.lastHook.set(sessionId, at);
    this.pending.delete(sessionId);
    if (this.evidence.delete(sessionId)) this.refresh();
  }

  /**
   * After a successful poll: waits that ended with no hook become evidence; sessions that are not
   * tracked any more (ended, removed, not live, hosted) drop out of everything.
   */
  evaluate(now: number, tracked: (sessionId: string) => boolean): void {
    for (const id of [...this.polledBusy.keys(), ...this.lastHook.keys()]) {
      if (tracked(id)) continue;
      this.polledBusy.delete(id);
      this.lastHook.delete(id);
      this.pending.delete(id);
      this.evidence.delete(id);
    }
    for (const [id, until] of this.pending) {
      if (now < until) continue;
      this.pending.delete(id);
      this.evidence.add(id);
    }
    this.refresh();
  }

  /** The Mac woke: waits restart, and a session needs a fresh idle poll before it can count. */
  reset(): void {
    this.pending.clear();
    this.polledBusy.clear();
  }

  private refresh(): void {
    const active = this.evidence.size > 0;
    if (active === this.active) return;
    this.active = active;
    this.onChange(active);
  }
}
