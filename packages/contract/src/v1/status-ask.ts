/**
 * FB-87: the status ask texts the hub sends to an agent, in one shared place. The meadow's
 * ask (`STATUS_PROMPT`) and the subagent watchdog's ask (`watchdogAskText`, AD-66) are fixed
 * English texts with a language clause; the transcript mapping recognises them (and the first,
 * Ukrainian `STATUS_PROMPT`) with `isStatusAsk`, so the hub's conversation view can leave them
 * out. Nothing from a session is ever added to a text (R8, C2).
 */

/** Asks the agent to answer in the language the user has been using. */
export const STATUS_LANGUAGE_CLAUSE =
  "Answer in the language of this conversation's previous messages.";

/** The meadow's one text to a main agent (OQ-E05-4, changed 2026-12-18). */
export const STATUS_PROMPT = `Status check from agent-hub: what is your status and the status of your subagents? Are they all working? Is anything stuck? Answer briefly. ${STATUS_LANGUAGE_CLAUSE}`;

/** The text before FB-87, still in old transcripts. */
export const LEGACY_STATUS_PROMPT_UK =
  "Перевірка статусу з хабу: який твій статус і статус твоїх субагентів? Чи всі зараз працюють? Чи є застряглі? Відповідай коротко.";

/** The fixed AD-66 text: names only the subagent's type, its local start time and the silent minutes. */
export function watchdogAskText(input: {
  agentType: string;
  clock: string;
  silentMinutes: number;
}): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is stripped
  const type = input.agentType.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").slice(0, 128);
  return `agent-hub status check: your background agent ${type} (started ${input.clock}) has shown no activity for ${input.silentMinutes} min. Check on it with your own tools and reply in one line; change nothing else. ${STATUS_LANGUAGE_CLAUSE}`;
}

/** The watchdog's ask, before and after the language clause (type up to 128 characters). */
const WATCHDOG_ASK =
  /^agent-hub status check: your background agent [^\n]{0,128} \(started [^)\n]{1,16}\) has shown no activity for \d{1,6} min\. Check on it with your own tools and reply in one line; change nothing else\.(?: Answer in the language of this conversation's previous messages\.)?$/;

/** Whether the (trimmed) text is a status ask the hub sends: the meadow's or the watchdog's. */
export function isStatusAsk(text: string): boolean {
  const t = text.trim();
  return t === STATUS_PROMPT || t === LEGACY_STATUS_PROMPT_UK || WATCHDOG_ASK.test(t);
}
