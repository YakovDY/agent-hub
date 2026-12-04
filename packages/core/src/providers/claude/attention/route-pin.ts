/**
 * The pin of the plugin route's `answer_tool` (AD-56, OQ-E03-1): it was read from Swttch 0.39's
 * source and is called only on that series; any other or unreadable version fails closed.
 */
export function answerToolVersionOk(version: string | null): boolean {
  return version !== null && /^0\.39\.\d+$/.test(version);
}
