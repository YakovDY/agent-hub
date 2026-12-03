import { NetworkError, newCommandId } from "./client.ts";

/**
 * Runs a command and, when it fails with a `NetworkError`, waits for the link to come back
 * (`waitForLink(since)` resolves true once a frame arrived after `since`) and runs it again with
 * the SAME `commandId`, so the core acts once (AD-77). Rethrows when the wait fails or `rounds`
 * resends are used up. Only for commands whose late repeat is safe (`attention.answer`).
 */
export async function sendAcrossDrops<T>(
  run: (commandId: string) => Promise<T>,
  waitForLink: (since: number) => Promise<boolean>,
  options: { rounds?: number; now?: () => number } = {},
): Promise<T> {
  const { rounds = 3, now = Date.now } = options;
  const commandId = newCommandId();
  for (let round = 0; ; round += 1) {
    try {
      return await run(commandId);
    } catch (error) {
      if (!(error instanceof NetworkError) || round >= rounds) throw error;
      if (!(await waitForLink(now()))) throw error;
    }
  }
}
