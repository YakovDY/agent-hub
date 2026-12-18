import { execFile } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const GUARD = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "guard.mjs");

/** Runs `guard.mjs` (async, so an in-process fake hub keeps answering). */
export function runCli(args, { home, env = {}, cwd } = {}) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [GUARD, ...args],
      {
        cwd,
        env: {
          PATH: process.env.PATH,
          HOME: home,
          AGENT_HUB_GUARD_HOME: home,
          AGENT_HUB_HOME: join(home, "no-hub-home"),
          AGENT_HUB_GUARD_NO_NOTIFY: "1",
          AGENT_HUB_GUARD_NO_CAFFEINATE: "1",
          ...env,
        },
        timeout: 60_000,
      },
      (error, stdout, stderr) => resolve({ status: error ? (error.code ?? 1) : 0, stdout, stderr }),
    );
  });
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function until(what, probe, ms = 15_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(50);
  }
}

export const FAST_TIMING = JSON.stringify({
  tickMs: 250,
  graceMs: 400,
  exhaustedSleepMs: 400,
  probeIntervalMs: 400,
  probeRetryMs: 400,
  stopWhenIntervalMs: 200,
});
