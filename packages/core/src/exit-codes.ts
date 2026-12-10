/** Process exit codes of agent-hub-core. launchd and tests read these. */
export const ExitCode = {
  ok: 0,
  /** Invalid config, failed migration or any other fatal boot error. */
  fatal: 1,
  /** Another agent-hub-core already runs with this home (EX_TEMPFAIL). */
  anotherCore: 75,
  /** `hub.db` is newer than this code's migrations (EX_CONFIG). */
  storeTooNew: 78,
} as const;
export type ExitCode = (typeof ExitCode)[keyof typeof ExitCode];
