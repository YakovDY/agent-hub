/** FB-83 R5: a view's hold on one tracked command (see `outcomes.ts`). */
import type { ProviderMachine } from "@agent-hub/contract";
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { getCommandOutcome } from "../api/outcomes.ts";
import { session } from "../auth/session.ts";
import { isHeld, type OutcomeState, OutcomeStore } from "./outcomes.ts";

/** How often an unsettled command is asked about while its view is open. */
export const OUTCOME_CHECK_MS = 5_000;

export const outcomes = new OutcomeStore({
  query: (commandId) => session.authed((token) => getCommandOutcome(token, commandId)),
});

/** Links over which the other computer cannot be asked now. */
const AWAY: ReadonlySet<string> = new Set(["connecting", "offline", "outdated", "main_outdated"]);

/**
 * Asks about an unsettled command now and every few seconds, while its computer can be asked;
 * returns what stops the asking.
 */
export function followOutcome(
  store: Pick<OutcomeStore, "check" | "giveUp">,
  key: string,
  link: ProviderMachine["link"] | undefined,
): (() => void) | undefined {
  if (link === "unpaired") {
    store.giveUp(key);
    return undefined;
  }
  if (link !== undefined && AWAY.has(link)) return undefined;
  void store.check(key);
  const timer = setInterval(() => void store.check(key), OUTCOME_CHECK_MS);
  return () => clearInterval(timer);
}

export function useOutcome(
  key: string | null,
  machine: ProviderMachine | null | undefined,
  handlers: {
    /** `text`: what was sent; another tab's box may hold something else by now. */
    onDelivered?: (response: unknown, text: string) => void;
    onRejected?: (error: unknown) => void;
  } = {},
): { state: OutcomeState | null; held: boolean; drop: () => void; dismiss: () => void } {
  const read = () => (key === null ? null : outcomes.get(key));
  const state = useSyncExternalStore(outcomes.subscribe, read, read);
  const latest = useRef(handlers);
  latest.current = handlers;
  const phase = state?.phase;
  const link = machine?.link;

  const settle = useCallback(() => {
    if (key === null) return;
    const now = outcomes.get(key);
    if (now?.phase === "delivered") latest.current.onDelivered?.(now.response, now.text);
    else if (now?.phase === "rejected") latest.current.onRejected?.(now.error);
    else return;
    outcomes.consume(key);
  }, [key]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new phase is what to react to
  useEffect(settle, [settle, phase]);

  useEffect(() => {
    if (key === null || phase !== "unsettled") return;
    return followOutcome(outcomes, key, link);
  }, [key, phase, link]);

  const drop = useCallback(() => {
    if (key !== null) outcomes.drop(key);
  }, [key]);
  const dismiss = useCallback(() => {
    if (key !== null) outcomes.dismiss(key);
  }, [key]);
  return { state, held: isHeld(state), drop, dismiss };
}
