/**
 * FB-116: whether this page's own core has stopped answering. A short reconnect and an update of
 * the hub say nothing: the page must have been without its core for a while, and then a plain
 * question to the core must fail too.
 */

/** How long the link is down before the core is asked. */
export const AWAY_AFTER_MS = 10_000;
/** A page that could not sign in at all (started from the cache) is asked about sooner. */
export const COLD_AFTER_MS = 1500;
export const ASK_EVERY_MS = 5000;
const ASK_TIMEOUT_MS = 4000;

export async function coreAnswers(fetchFn: typeof fetch = fetch): Promise<boolean> {
  try {
    const response = await fetchFn("/api/meta", {
      cache: "no-store",
      signal: AbortSignal.timeout(ASK_TIMEOUT_MS),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Asks after `after` ms, then again and again: `onChange` hears whether the core is away. An
 * answer goes on being looked for, so the panel leaves when the core is back. Returns the stop.
 */
export function watchCore(options: {
  after: number;
  onChange: (away: boolean) => void;
  ask?: () => Promise<boolean>;
}): () => void {
  const ask = options.ask ?? (() => coreAnswers());
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  const look = async () => {
    const answers = await ask();
    if (stopped) return;
    options.onChange(!answers);
    timer = setTimeout(() => void look(), ASK_EVERY_MS);
  };
  timer = setTimeout(() => void look(), options.after);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
