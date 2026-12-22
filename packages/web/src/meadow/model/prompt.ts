import { STATUS_PROMPT } from "@agent-hub/contract";
import { runsOnMachine } from "../../providers/machines.ts";
import { isUnsettled } from "../../state/outcomes.ts";
import { slimeId, subId } from "./select.ts";

/**
 * The one text the meadow ever sends to a main agent (R8, C2; OQ-E05-4, English with a language
 * clause since FB-87). Lives in the contract so the transcript mapping can recognise it.
 */
export { STATUS_PROMPT };

/** How long a send waits behind its "Cancel" bubble (ms). */
export const CONFIRM_MS = 3000;
/** One status ask per agent per this many ms (per device, in memory). */
export const COOLDOWN_MS = 60_000;
/** How long an info bubble shows, ms; an error shows longer. */
export const INFO_MS = 3000;
export const ERROR_MS = 5000;

/** What the prompt model reads of a session: the core's own words, never the meadow's reading. */
export interface PromptSession {
  sessionId: string;
  state: string;
  origin: string;
  title: string | null;
  steer: { message: boolean; continue: boolean; reason: string | null };
  provider?: string | undefined;
}

export interface PromptSubagent {
  sessionId: string;
  agentId: string;
  state: string;
  ask: { possible: boolean; reason: string | null };
}

export interface PromptAttention {
  id: string;
  sessionId: string;
  openedAt: string;
}

/** The slice of the roster the prompt model decides from. */
export interface PromptRoster {
  sessions: readonly PromptSession[];
  subagents: readonly PromptSubagent[];
  /** Open attention requests. */
  attention: readonly PromptAttention[];
  /** FB-83: a provider with `machine` is another computer. */
  providers?: readonly { id: string; machine?: unknown }[] | null;
}

/** A slime: a session, or one of its subagents. */
export interface PromptTarget {
  sessionId: string;
  agentId: string | null;
}

export type SendCommand = "message" | "continue" | "ask";

export type Outcome =
  /** A working agent, or one that is gone: the landing bounce is all the user sees. */
  | { kind: "bounce" }
  /** A waiting agent: open its newest request (or its conversation). */
  | { kind: "open"; attentionId: string | null }
  | { kind: "send"; command: SendCommand; title: string | null }
  | { kind: "refuse"; reason: { kind: "steer" | "ask" | "phpstorm"; code: string | null } };

export const targetKey = (t: PromptTarget): string =>
  t.agentId === null ? slimeId(t.sessionId) : subId(t.sessionId, t.agentId);

/** The AD-92 table, first match wins, read from the current roster. */
export function decide(target: PromptTarget, roster: PromptRoster): Outcome {
  if (target.agentId !== null) {
    const sub = roster.subagents.find(
      (s) => s.sessionId === target.sessionId && s.agentId === target.agentId,
    );
    if (sub === undefined) return { kind: "bounce" };
    if ((sub.state === "silent" || sub.state === "flagged_stuck") && sub.ask.possible) {
      return { kind: "send", command: "ask", title: null };
    }
    return { kind: "refuse", reason: { kind: "ask", code: sub.ask.reason } };
  }
  const session = roster.sessions.find((s) => s.sessionId === target.sessionId);
  if (session === undefined || session.state === "working") return { kind: "bounce" };
  if (session.state === "waiting") {
    let newest: PromptAttention | null = null;
    for (const a of roster.attention) {
      if (a.sessionId !== session.sessionId) continue;
      if (newest === null || Date.parse(a.openedAt) >= Date.parse(newest.openedAt)) newest = a;
    }
    // A waiting session always has a held permission, question or input prompt (every source of
    // `waiting` sets one), even when its attention row is late: a message cannot reach the agent
    // before it is answered, and nobody would see the ask. So it opens (FB-87 decision 1: waiting
    // on background work is `idle`, which already takes the message branch below).
    return { kind: "open", attentionId: newest?.id ?? null };
  }
  const { steer } = session;
  // FB-83 R5: another computer's session follows `steer`; a refusal for the computer's own
  // reason (away, too old) says that, never where its agent was started.
  if (runsOnMachine(roster.providers, session) && steer.reason?.startsWith("machine_")) {
    return { kind: "refuse", reason: { kind: "steer", code: steer.reason } };
  }
  if ((session.state === "idle" || session.state === "asleep") && steer.message) {
    return { kind: "send", command: "message", title: session.title };
  }
  if (steer.continue && session.origin !== "plugin") {
    return { kind: "send", command: "continue", title: session.title };
  }
  if (session.state === "asleep" && session.origin === "plugin") {
    return { kind: "refuse", reason: { kind: "phpstorm", code: null } };
  }
  return { kind: "refuse", reason: { kind: "steer", code: steer.reason } };
}

const sameSend = (a: Outcome, b: Outcome): boolean =>
  a.kind === "send" && b.kind === "send" && a.command === b.command;

/** The three existing client commands, injected (AD-82): nothing else is ever sent. */
export interface PromptCommands {
  message(sessionId: string, text: string): Promise<unknown>;
  continue(sessionId: string, text: string): Promise<unknown>;
  ask(sessionId: string, agentId: string): Promise<unknown>;
}

export type BubbleKind =
  | "pending"
  | "sending"
  | "asked"
  | "changed"
  | "cooldown"
  | "failed"
  | "refused";

/** One bubble over a slime, as the page draws it. */
export interface BubbleView {
  key: string;
  target: PromptTarget;
  kind: BubbleKind;
  command: SendCommand | null;
  title: string | null;
  /** `pending`: when it sends (ms). Other kinds: when it closes; `sending` never closes by time. */
  until: number;
  /** `cooldown`: whole seconds left. */
  secondsLeft: number;
  /** `failed`: the error the client threw. */
  error: unknown;
  /** `refused`: why the core says no. */
  reason: Extract<Outcome, { kind: "refuse" }>["reason"] | null;
}

export type NudgeResult = Outcome | { kind: "cooldown"; secondsLeft: number } | { kind: "ignored" };

/**
 * The pending sends of the meadow (AD-92). A nudge opens a bubble: a send waits `CONFIRM_MS`
 * behind "Cancel"; at the end the outcome is decided again from the current roster, and only an
 * unchanged send goes out, once, with the fixed text. One send per agent is in flight at a time and
 * a success starts a `COOLDOWN_MS` cooldown for that agent; an error or a cancel starts none. No
 * timers: the engine frame calls `tick`.
 */
export class PromptQueue {
  readonly #commands: PromptCommands;
  readonly #clock: () => number;
  readonly #bubbles = new Map<string, BubbleView>();
  readonly #original = new Map<string, Outcome>();
  readonly #cooldownUntil = new Map<string, number>();
  readonly #listeners = new Set<() => void>();

  constructor(deps: { commands: PromptCommands; clock: () => number }) {
    this.#commands = deps.commands;
    this.#clock = deps.clock;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** The open bubbles, oldest first; a new array on every call. */
  view(): BubbleView[] {
    return [...this.#bubbles.values()];
  }

  nudge(target: PromptTarget, roster: PromptRoster, now: number): NudgeResult {
    const key = targetKey(target);
    if (this.#bubbles.has(key)) return { kind: "ignored" };
    const outcome = decide(target, roster);
    if (outcome.kind === "refuse") {
      this.#open(key, target, "refused", now + INFO_MS, { reason: outcome.reason });
      return outcome;
    }
    if (outcome.kind !== "send") return outcome;
    const cooldown = this.#cooldownUntil.get(key) ?? 0;
    if (cooldown > now) {
      const secondsLeft = Math.ceil((cooldown - now) / 1000);
      this.#open(key, target, "cooldown", now + INFO_MS, { secondsLeft });
      return { kind: "cooldown", secondsLeft };
    }
    this.#original.set(key, outcome);
    this.#open(key, target, "pending", now + CONFIRM_MS, {
      command: outcome.command,
      title: outcome.title,
    });
    return outcome;
  }

  /** Cancel (button, Esc) of one pending send: nothing is sent, no cooldown. */
  cancel(key: string): void {
    if (this.#bubbles.get(key)?.kind !== "pending") return;
    this.#bubbles.delete(key);
    this.#original.delete(key);
    this.#emit();
  }

  /** Esc or a hidden page: every pending send is cancelled. */
  cancelAll(): void {
    for (const [key, bubble] of [...this.#bubbles]) {
      if (bubble.kind !== "pending") continue;
      this.#bubbles.delete(key);
      this.#original.delete(key);
    }
    this.#emit();
  }

  /** Time passes: a pending send is re-decided and goes out, and info bubbles close. */
  tick(now: number, roster: PromptRoster): void {
    let changed = false;
    for (const [key, bubble] of [...this.#bubbles]) {
      if (bubble.kind === "sending" || now < bubble.until) continue;
      if (bubble.kind !== "pending") {
        this.#bubbles.delete(key);
        changed = true;
        continue;
      }
      this.#resolve(key, bubble, now, roster);
      changed = true;
    }
    if (changed) this.#emit();
  }

  #resolve(key: string, bubble: BubbleView, now: number, roster: PromptRoster): void {
    const before = this.#original.get(key);
    this.#original.delete(key);
    const outcome = decide(bubble.target, roster);
    if (before === undefined || !sameSend(before, outcome) || outcome.kind !== "send") {
      this.#set(key, { ...bubble, kind: "changed", until: now + INFO_MS });
      return;
    }
    this.#set(key, { ...bubble, kind: "sending", command: outcome.command, until: Infinity });
    const { sessionId, agentId } = bubble.target;
    const call =
      outcome.command === "ask"
        ? this.#commands.ask(sessionId, agentId as string)
        : this.#commands[outcome.command](sessionId, STATUS_PROMPT);
    call.then(
      () => {
        const at = this.#clock();
        this.#cooldownUntil.set(key, at + COOLDOWN_MS);
        this.#finish(key, { kind: "asked", until: at + INFO_MS });
      },
      (error: unknown) => {
        // FB-83 R5: it may have reached the other computer: an immediate second nudge waits.
        const session = roster.sessions.find((s) => s.sessionId === sessionId);
        if (session && runsOnMachine(roster.providers, session) && isUnsettled(error)) {
          this.#cooldownUntil.set(key, this.#clock() + COOLDOWN_MS);
        }
        this.#finish(key, { kind: "failed", until: this.#clock() + ERROR_MS, error });
      },
    );
  }

  #finish(key: string, patch: Partial<BubbleView>): void {
    const bubble = this.#bubbles.get(key);
    if (bubble === undefined) return;
    this.#set(key, { ...bubble, ...patch });
    this.#emit();
  }

  #open(
    key: string,
    target: PromptTarget,
    kind: BubbleKind,
    until: number,
    extra: Partial<BubbleView>,
  ): void {
    this.#bubbles.set(key, {
      key,
      target,
      kind,
      command: null,
      title: null,
      until,
      secondsLeft: 0,
      error: null,
      reason: null,
      ...extra,
    });
    this.#emit();
  }

  #set(key: string, bubble: BubbleView): void {
    this.#bubbles.set(key, bubble);
  }

  #emit(): void {
    for (const listener of [...this.#listeners]) listener();
  }
}
