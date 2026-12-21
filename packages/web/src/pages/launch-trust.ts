/**
 * FB-95: the launch form's folder-trust flow as pure steps, so the rules are testable without a
 * DOM. `asking`: the question is on screen; `trusted`: the user said yes once (kept while the
 * form lives, so a launch that then fails for another reason does not ask again).
 */
export interface TrustState {
  asking: boolean;
  trusted: boolean;
}

export const TRUST_START: TrustState = { asking: false, trusted: false };

export interface TrustStep {
  state: TrustState;
  /** Whether the launch request goes out now, and with what `trustFolder`. */
  send: false | { trustFolder: boolean };
}

/** The launch button: the first press in a folder to ask about shows the question, sends nothing. */
export function pressLaunch(state: TrustState, trustRequired: boolean): TrustStep {
  if (state.asking) return { state, send: false };
  if (trustRequired && !state.trusted) return { state: { ...state, asking: true }, send: false };
  return { state, send: { trustFolder: state.trusted } };
}

/** "Довіряю, запустити". */
export function acceptTrust(): TrustStep {
  return { state: { asking: false, trusted: true }, send: { trustFolder: true } };
}

/** "Не зараз" or Escape: back to the form, nothing sent, nothing remembered. */
export function declineTrust(state: TrustState): TrustStep {
  return { state: { ...state, asking: false }, send: false };
}

/** The core refused `folder_trust_required` (the form's own knowledge was stale). */
export function coreDemandedTrust(state: TrustState): TrustState {
  return state.trusted ? state : { ...state, asking: true };
}
