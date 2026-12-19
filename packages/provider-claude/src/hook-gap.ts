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
/**
 * The session must stay `busy` in every successful poll this long from the poll that opened the
 * wait (and in at least `HOOK_GAP_MIN_SAMPLES` of them). Measured on Claude Code 2.1.353: `/context`
 * shows `busy` for about 2 polls with no hook, `/model` and `/help` show `waiting` ("dialog open")
 * with no hook, and a shell-mode `!cmd` is `busy` with only a `Stop` hook; none is a turn.
 */
export const HOOK_GAP_STEADY_MS = 60_000;
export const HOOK_GAP_MIN_SAMPLES = 3;
/** The wait after the poll's moment for the hook that should have come. */
export const HOOK_GAP_WAIT_MS = 10 * 60_000;

export class HookGapWatch {
  /** Last poll verdict per session: true busy, false not busy; absent: not seen by this process. */
  private readonly polledBusy = new Map<string, boolean>();
  private readonly lastHook = new Map<string, number>();
  /** Sessions that turned busy through the poll: their wait, steady (`busy` throughout) or not yet. */
  private readonly pending = new Map<
    string,
    { from: number; until: number; samples: number; steady: boolean }
  >();
  /** Sessions the current poll listed (a missing row breaks an unsteady wait). */
  private readonly listed = new Set<string>();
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
   * One live session's row of a successful poll. `busy` is the raw status `busy` only (`waiting`,
   * whatever its reason, is not). `becameBusy`: the session's own state was not busy before this
   * poll and the poll moved it to busy (the caller decides; a hook never does). `at` is the
   * poll's start.
   */
  polled(sessionId: string, busy: boolean, becameBusy: boolean, at: number): void {
    const before = this.polledBusy.get(sessionId);
    this.polledBusy.set(sessionId, busy);
    this.listed.add(sessionId);
    const wait = this.pending.get(sessionId);
    if (wait !== undefined && !wait.steady) {
      if (!busy) {
        this.pending.delete(sessionId);
        return;
      }
      wait.samples += 1;
      wait.steady = at - wait.from >= HOOK_GAP_STEADY_MS && wait.samples >= HOOK_GAP_MIN_SAMPLES;
    }
    if (!busy || !becameBusy || before !== false) return;
    if (this.pending.has(sessionId) || this.evidence.has(sessionId)) return;
    const hook = this.lastHook.get(sessionId);
    if (hook !== undefined && at - hook <= HOOK_GAP_LOOKBACK_MS) return;
    this.pending.set(sessionId, {
      from: at,
      until: at + HOOK_GAP_WAIT_MS,
      samples: 1,
      steady: false,
    });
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
    for (const [id, wait] of this.pending) {
      if (!wait.steady && !this.listed.has(id))
        this.pending.delete(id); // a missing row
      else if (wait.steady && now >= wait.until) {
        this.pending.delete(id);
        this.evidence.add(id);
      } else if (now >= wait.until) this.pending.delete(id);
    }
    this.listed.clear();
    this.refresh();
  }

  /** The Mac woke: waits restart, and a session needs a fresh idle poll before it can count. */
  reset(): void {
    this.pending.clear();
    this.listed.clear();
    this.polledBusy.clear();
  }

  private refresh(): void {
    const active = this.evidence.size > 0;
    if (active === this.active) return;
    this.active = active;
    this.onChange(active);
  }
}

export interface HookGapNotice {
  code: "no-hooks";
  tone: "warn";
  active: boolean;
}

/**
 * The watch and its notice: emitted on change once `start` gave the emitter, and again as
 * active by `start` when it became active before (as `poll_failing` is).
 */
export function createHookGapNotice() {
  let emit: ((notice: HookGapNotice) => void) | null = null;
  const watch = new HookGapWatch((active) => emit?.({ code: "no-hooks", tone: "warn", active }));
  return {
    watch,
    start(next: (notice: HookGapNotice) => void): void {
      emit = next;
      if (watch.isActive) next({ code: "no-hooks", tone: "warn", active: true });
    },
  };
}
