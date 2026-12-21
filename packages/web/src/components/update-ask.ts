/**
 * FB-64 D4: the update card's two questions (settings consent before an install, data loss before
 * a return) as pure steps, the same shape as the launch form's folder trust (`launch-trust.ts`).
 * `asking`: the question is on screen. Nothing is sent until the user agrees.
 */
export interface AskState {
  asking: boolean;
}

export const ASK_START: AskState = { asking: false };

export interface AskStep {
  state: AskState;
  /** Whether the request goes out now. */
  send: boolean;
}

/** The main button or the "return" link: asks first when the request needs consent. */
export function pressAction(state: AskState, needsConsent: boolean): AskStep {
  if (state.asking) return { state, send: false };
  if (needsConsent) return { state: { asking: true }, send: false };
  return { state, send: true };
}

/** "Погоджуюся, встановити" or "Повернути": sends with the consent flag. */
export function acceptAsk(): AskStep {
  return { state: { asking: false }, send: true };
}

/** "Не зараз" or Escape: back to the card, nothing sent. */
export function declineAsk(): AskStep {
  return { state: { asking: false }, send: false };
}

/** The core refused for consent (the card's own knowledge was stale): ask now. */
export function coreDemandedConsent(state: AskState): AskState {
  return state.asking ? state : { asking: true };
}
