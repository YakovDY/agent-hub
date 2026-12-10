/** The selected conversation as the route names it (AD-90): a session, or one of its subagents. */
export type Selection = { sessionId: string; agentId: string | null } | null;

export const sameSelection = (a: Selection, b: Selection): boolean =>
  a === b || (a !== null && b !== null && a.sessionId === b.sessionId && a.agentId === b.agentId);

/** Slime id of a main slime (AD-83). */
export const slimeId = (sessionId: string): string => `s:${sessionId}`;
/** Slime id of a subagent slime. */
export const subId = (sessionId: string, agentId: string): string => `a:${sessionId}:${agentId}`;

/** The slime id a selection points at, or null. */
export const selectedId = (sel: Selection): string | null =>
  sel === null
    ? null
    : sel.agentId === null
      ? slimeId(sel.sessionId)
      : subId(sel.sessionId, sel.agentId);
