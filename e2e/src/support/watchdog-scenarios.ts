/**
 * The E04 watchdog scenarios shared by the vitest harness check (`watchdog.e2e.test.ts`) and the
 * pre-ship gate (`run-e04.ts`): the scaled thresholds, the prompts of the real `claude` turns and
 * the bands the assertions use. Prompts are tiny (haiku, one short turn each) and only name the
 * tool calls; a bare `sleep` is auto-backgrounded by Claude Code, so waits are `python3` calls.
 */

/** The scaled thresholds of every E04 e2e core (config only; the code has no test switch). */
export const SCALED_WATCHDOG = {
  watchdogSilentMs: 15_000,
  watchdogAskMs: 20_000,
  watchdogFlagMs: 30_000,
  watchdogLongRunningMs: 40_000,
} as const;

/** The flag comes at most this long after the subagent's last sign of life (flag 30 s + a tick). */
export const FLAG_BAND_MS = 40_000;

/** A: a foreground subagent runs a 60 s `python3 time.sleep` (no CPU). */
export const SCENARIO_A_PROMPT =
  "Use the Agent tool exactly once, with subagent_type general-purpose, in the foreground, " +
  "to run this Bash command and nothing else (it waits without CPU; Claude Code turns a bare " +
  "`sleep` into a background task, so the wait is a python call): " +
  '`python3 -c "import time; time.sleep(60)"`. Then reply with the word: done.';

/** B: a foreground subagent runs a 60 s CPU-busy command. */
export const SCENARIO_B_PROMPT =
  "Use the Agent tool exactly once, with subagent_type general-purpose, in the foreground, " +
  "to run this Bash command and nothing else: " +
  "`python3 -c \"import time; e=time.time()+60; exec('while time.time()<e: pass')\"`. " +
  "Then reply with the word: done.";

/** C: three separate Bash calls, so the echo is a sign of life that ends episode 1. */
export const SCENARIO_C_STEPS = [
  '`python3 -c "import time; time.sleep(45)"`',
  "`echo x`",
  '`python3 -c "import time; time.sleep(60)"`',
] as const;

/** C: a hub-launched agent starts a background subagent with the three steps and ends its turn. */
export const SCENARIO_C_PROMPT =
  "Use the Agent tool exactly once, with subagent_type general-purpose and " +
  "run_in_background true. The subagent must make exactly three separate Bash tool calls, " +
  `one after the other, and nothing else: ${SCENARIO_C_STEPS.join(", then ")}. ` +
  "Then end your own turn with the single word: started.";
