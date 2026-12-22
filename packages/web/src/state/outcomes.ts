/**
 * FB-83 R5: commands that carry the user's text to another computer. The id is kept with the
 * draft before anything is sent. When the answer is lost, the text stays, nothing is sent again,
 * and the hub is asked what became of that id until it knows. Only the user's own press sends a
 * new command. Commands of this computer never come here.
 */
import { type CommandOutcomeResult, ErrorCodes } from "@agent-hub/contract";
import { ApiError, newCommandId, toApiError } from "../api/client.ts";
import { NotPairedError } from "../auth/session.ts";
import { type DraftNotice, holdDraft, loadDraft, releaseDraft, removeDraft } from "./drafts.ts";

/** `text` is what was sent: only that is cleared from a box when it was delivered. */
export type OutcomeState =
  | { phase: "sending"; commandId: string; text: string }
  /** `since`: when it was sent (ms). */
  | { phase: "unsettled"; commandId: string; text: string; since: number }
  | { phase: "delivered"; commandId: string; text: string; response: unknown }
  | { phase: "rejected"; commandId: string; error: ApiError }
  | { phase: DraftNotice };

/** Codes after which the command may or may not have run. */
const UNSETTLED_CODES: ReadonlySet<string> = new Set([
  ErrorCodes.unknownOutcome,
  ErrorCodes.internal,
  // No error envelope at all: a tunnel's or a proxy's own page.
  "unknown",
]);

/** Whether a failed command may nevertheless have been delivered. */
export function isUnsettled(error: unknown): boolean {
  if (error instanceof ApiError) return UNSETTLED_CODES.has(error.code);
  // A lost connection, a time limit, an answer that cannot be read.
  return !(error instanceof NotPairedError);
}

/** Whether the command is on its way or its end is unknown: nothing new is sent meanwhile. */
export function isHeld(state: OutcomeState | null): boolean {
  return state?.phase === "sending" || state?.phase === "unsettled";
}

export interface OutcomeDeps {
  query: (commandId: string) => Promise<CommandOutcomeResult>;
  newId?: () => string;
}

export class OutcomeStore {
  readonly #deps: OutcomeDeps;
  readonly #states = new Map<string, OutcomeState>();
  readonly #checking = new Set<string>();
  readonly #listeners = new Set<() => void>();

  constructor(deps: OutcomeDeps) {
    this.#deps = deps;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  /** What this page knows of `key`, else what the draft kept over a reload. */
  get(key: string): OutcomeState | null {
    const held = this.#states.get(key);
    if (held) return held;
    const draft = loadDraft(key);
    let restored: OutcomeState | null = null;
    if (draft?.pending) {
      const { commandId } = draft.pending;
      restored = { phase: "unsettled", commandId, text: draft.text, since: draft.updatedAt };
    } else if (draft?.notice) restored = { phase: draft.notice };
    // Cached so that every read returns the same object; no listener needs telling.
    if (restored) this.#states.set(key, restored);
    return restored;
  }

  /**
   * One send of `text` under a new id. `delivered: false`: the end is unknown (or an earlier
   * command still is, and nothing was sent). A refusal that says it did not run is thrown.
   */
  async send<R>(
    key: string,
    text: string,
    run: (commandId: string) => Promise<R>,
  ): Promise<{ delivered: true; value: R } | { delivered: false }> {
    if (isHeld(this.get(key))) return { delivered: false };
    const commandId = (this.#deps.newId ?? newCommandId)();
    const since = Date.now();
    holdDraft(key, text, commandId);
    this.#set(key, { phase: "sending", commandId, text });
    try {
      const value = await run(commandId);
      removeDraft(key);
      // The caller has the answer itself; `response` is only for one found out later.
      this.#set(key, { phase: "delivered", commandId, text, response: null });
      return { delivered: true, value };
    } catch (error) {
      if (isUnsettled(error)) {
        this.#set(key, { phase: "unsettled", commandId, text, since });
        return { delivered: false };
      }
      // `command_closed`: an outcome query closed the id before the command got there.
      if (error instanceof ApiError && error.code === ErrorCodes.commandClosed) {
        this.#settle(key, "never");
        return { delivered: false };
      }
      releaseDraft(key, null);
      if (error instanceof ApiError) this.#set(key, { phase: "rejected", commandId, error });
      else this.#set(key, null);
      throw error;
    }
  }

  /** Asks once what became of an unsettled command. */
  async check(key: string): Promise<void> {
    const state = this.get(key);
    if (state?.phase !== "unsettled" || this.#checking.has(key)) return;
    const { commandId, text } = state;
    this.#checking.add(key);
    try {
      let outcome: CommandOutcomeResult;
      try {
        outcome = await this.#deps.query(commandId);
      } catch (error) {
        // Not known to the hub at all; anything else is asked again later.
        if (!(error instanceof ApiError && error.status === 404)) return;
        outcome = { state: "unknown" };
      }
      const now = this.#states.get(key);
      if (now?.phase !== "unsettled" || now.commandId !== commandId) return;
      if (outcome.state === "running") return;
      if (outcome.state === "never" || outcome.state === "unknown") {
        this.#settle(key, outcome.state);
        return;
      }
      if (outcome.httpStatus < 300) {
        removeDraft(key);
        this.#set(key, { phase: "delivered", commandId, text, response: outcome.response });
        return;
      }
      const error = toApiError(outcome.httpStatus, outcome.response);
      if (isUnsettled(error)) this.#settle(key, "unknown");
      else if (error.code === ErrorCodes.commandClosed) this.#settle(key, "never");
      else {
        releaseDraft(key, null);
        this.#set(key, { phase: "rejected", commandId, error });
      }
    } finally {
      this.#checking.delete(key);
    }
  }

  /** The computer can no longer be asked (access revoked): the end stays unknown. */
  giveUp(key: string): void {
    if (this.get(key)?.phase === "unsettled") this.#settle(key, "unknown");
  }

  /**
   * The user stops waiting for the answer: the text stays, a new press sends a new command,
   * and the warning is the one of an unknown end.
   */
  drop(key: string): void {
    this.giveUp(key);
  }

  /** The user emptied the box: a word about the text that was there is over. */
  dismiss(key: string): void {
    const phase = this.get(key)?.phase;
    if (phase !== "never" && phase !== "unknown") return;
    releaseDraft(key, null);
    this.#set(key, null);
  }

  /** The view took a `delivered` or `rejected` end. */
  consume(key: string): void {
    const phase = this.#states.get(key)?.phase;
    if (phase === "delivered" || phase === "rejected") this.#set(key, null);
  }

  #settle(key: string, notice: DraftNotice): void {
    releaseDraft(key, notice);
    this.#set(key, { phase: notice });
  }

  #set(key: string, state: OutcomeState | null): void {
    if (state === null) this.#states.delete(key);
    else this.#states.set(key, state);
    for (const listener of [...this.#listeners]) listener();
  }
}

/** The session a launch or a continue answered with, from a stored response. */
export function sessionIdOf(response: unknown): string | null {
  const result = (
    response as
      | { result?: { sessionId?: unknown; session?: { sessionId?: unknown } } }
      | null
      | undefined
  )?.result;
  // Another computer's stored answer may carry either, or neither.
  const id = result?.sessionId ?? result?.session?.sessionId;
  return typeof id === "string" ? id : null;
}
