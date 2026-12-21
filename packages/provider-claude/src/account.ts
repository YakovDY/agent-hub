/**
 * FB-95: what the Claude plugin knows of the CLI's sign-in. `alertOfError` names a failed turn's
 * alert from the SDK's error code (one rule for the host's `errorKind` and the `StopFailure`
 * hook); `ClaudeAccount` keeps the account state in memory only, from the usage run and the light
 * check (`usage/source.ts`), and answers `launch.describe` quickly. No e-mail, organisation or
 * credential is ever read; logs carry codes only.
 */
import { SessionAlert } from "@agent-hub/contract";
import type { CheckSignedOut } from "./usage/source.ts";

/** Codes that mean the account cannot be used (plan, payment, hold, verification, organisation). */
const ACCOUNT_PROBLEM_CODES: ReadonlySet<string> = new Set([
  "oauth_org_not_allowed",
  "account_on_hold",
  "verification_required",
  "billing_error",
  "cloud_credential_error",
]);

/** The alert of a turn that ended in an error, from the SDK's `error` code (null/unknown: generic). */
export function alertOfError(code: string | null | undefined): string {
  if (code === "authentication_failed") return SessionAlert.signedOut;
  if (code != null && ACCOUNT_PROBLEM_CODES.has(code)) return SessionAlert.accountProblem;
  return SessionAlert.turnError;
}

/** A signed-in answer older than this is re-checked in the background. */
export const ACCOUNT_FRESH_MS = 60_000;
/** The longest `describe` waits for a check. */
export const ACCOUNT_WAIT_MS = 1_500;
/** A signed-out answer younger than this is reused. */
export const ACCOUNT_REUSE_MS = 3_000;

export interface ClaudeAccountOptions {
  check: CheckSignedOut;
  /** The account went from signed out to signed in: account alerts of sessions fall back. */
  onSignedIn: () => void;
  now?: () => number;
  waitMs?: number;
}

export class ClaudeAccount {
  private signedOut: boolean | null = null;
  private checkedAt = 0;
  /** A turn failed with `signed_out` and none has ended well since. */
  private rejected = false;
  private inflight: Promise<void> | null = null;
  private readonly options: ClaudeAccountOptions;
  private readonly now: () => number;

  constructor(options: ClaudeAccountOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
  }

  /** The sign-in state a no-turn run read: true signed out, false signed in, null unknown (ignored). */
  report(signedOut: boolean | null): void {
    // A failed check says nothing: the known state stays (true, failed, false is a recovery).
    if (signedOut === null) return;
    const wasSignedOut = this.signedOut === true;
    this.signedOut = signedOut;
    this.checkedAt = this.now();
    if (wasSignedOut && signedOut === false) {
      this.rejected = false;
      this.options.onSignedIn();
    }
  }

  /** A turn failed: `signed_out` marks the account as rejected (an expired sign-in looks signed in). */
  turnFailed(alert: string): void {
    if (alert === SessionAlert.signedOut) this.rejected = true;
  }

  /** A turn ended well: the sign-in works. */
  turnEndedWell(): void {
    this.rejected = false;
  }

  /** For `launch.describe`: true when signed out or rejected (see the plan, rule 3). */
  async isSignedOut(): Promise<boolean> {
    const age = this.now() - this.checkedAt;
    if (this.signedOut === false) {
      if (age > ACCOUNT_FRESH_MS) void this.check();
    } else if (!(this.signedOut === true && age < ACCOUNT_REUSE_MS)) {
      let timer: NodeJS.Timeout | undefined;
      const wait = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, this.options.waitMs ?? ACCOUNT_WAIT_MS);
      });
      await Promise.race([this.check(), wait]);
      clearTimeout(timer);
    }
    return this.rejected || this.signedOut === true;
  }

  /** One check at a time, shared by the callers. */
  private check(): Promise<void> {
    this.inflight ??= this.options
      .check()
      .catch(() => null)
      .then((signedOut) => this.report(signedOut))
      .finally(() => {
        this.inflight = null;
      });
    return this.inflight;
  }
}
