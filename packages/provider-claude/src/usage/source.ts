/**
 * FB-49 P8: the Claude usage source. A no-turn SDK run (no prompt, so no model call, spike
 * `spikes/p8-probe`) asks the CLI for the plan's limits with the SDK's experimental usage
 * request; about 0.5 s, no tokens. The run loads no settings (no hooks fire), persists nothing
 * and starts in the hub's state folder; its session id is registered in `ListingSessions` so a
 * stray hook or poll row never reaches the roster.
 *
 * `AccountInfo.email` and `organization` are never read: only the plan, the auth method and
 * (FB-95) whether the CLI is signed out leave this file. A missing method is "no data" (`null`); an error or a timeout throws and the
 * core keeps the last snapshot.
 */

import type { ListingSessions } from "../commands/listing.ts";
import { cleanHostEnv } from "../control/launcher.ts";

/** One plan window; `key` is `five_hour`, `seven_day`, `seven_day_opus`, `seven_day_sonnet` or `model:<name>`. */
export interface RawWindow {
  key: string;
  /** Percent of the window used, 0..100. */
  usedPct: number;
  /** ISO time or null. */
  resetsAt: string | null;
}

export interface RawUsage {
  /** The subscription type as the CLI names it (`max`, `pro`, ...), or null. */
  plan: string | null;
  /** The API provider (`firstParty`, `bedrock`, ...), or null. */
  auth: string | null;
  /** `rate_limits_available`: false for API-key and third-party logins. */
  available: boolean;
  windows: RawWindow[];
  /** Server thresholds of the meter colour, when sent. */
  meter?: { warning: number; critical: number };
  /** ISO time of the run. */
  fetchedAt: string;
}

/** The slice of the SDK the usage run needs (tests inject a fake). */
export interface UsageSdk {
  query(params: { prompt: AsyncIterable<never>; options: Record<string, unknown> }): {
    accountInfo?(): Promise<unknown>;
    usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET?(opts: {
      skipBehaviors: boolean;
    }): Promise<unknown>;
    close(): void;
  };
}

export interface SdkUsageOptions {
  /** A function where the binary is known only later (the plugin's options). */
  claudeBin: string | (() => string);
  /** The hub's state folder: neutral, holds no project. */
  cwd: string;
  listing: ListingSessions;
  env?: NodeJS.ProcessEnv;
  loadSdk?: () => Promise<UsageSdk>;
  timeoutMs?: number;
  now?: () => number;
  /** FB-95: what the run's `accountInfo()` says of the sign-in (see `signedOutOf`). */
  onAccount?: (signedOut: boolean | null) => void;
}

export type ReadUsage = () => Promise<RawUsage | null>;
/** FB-95: the light check; true when the CLI has no sign-in, null when it cannot tell. */
export type CheckSignedOut = () => Promise<boolean | null>;

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown, max: number): string | null {
  return typeof value === "string" && value.length > 0 ? value.slice(0, max) : null;
}

function isoTime(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function window(key: string, raw: unknown): RawWindow | null {
  const source = record(raw);
  if (source === null) return null;
  const precise = source.utilization_precise;
  const used = typeof precise === "number" ? precise : source.utilization;
  if (typeof used !== "number" || !Number.isFinite(used)) return null;
  return {
    key,
    usedPct: Math.min(100, Math.max(0, used)),
    resetsAt: isoTime(source.resets_at),
  };
}

/** Maps the SDK's usage answer and the account info to the plugin's raw shape (pure). */
export function parseUsage(answer: unknown, account: unknown, fetchedAt: string): RawUsage {
  const source = record(answer) ?? {};
  const info = record(account) ?? {};
  const limits = record(source.rate_limits);
  const windows: RawWindow[] = [];
  if (limits !== null) {
    for (const key of ["five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet"]) {
      const parsed = window(key, limits[key]);
      if (parsed !== null) windows.push(parsed);
    }
    if (Array.isArray(limits.model_scoped)) {
      for (const item of limits.model_scoped.slice(0, 6)) {
        const name = text(record(item)?.display_name, 60);
        if (name === null) continue;
        const parsed = window(`model:${name}`, item);
        if (parsed !== null) windows.push(parsed);
      }
    }
  }
  const raw: RawUsage = {
    plan: text(source.subscription_type, 64) ?? text(info.subscriptionType, 64),
    auth: text(info.apiProvider, 64),
    available: source.rate_limits_available === true && limits !== null,
    windows,
    fetchedAt,
  };
  const meter = record(limits?.meter);
  if (meter !== null && typeof meter.warning === "number" && typeof meter.critical === "number") {
    raw.meter = { warning: meter.warning, critical: meter.critical };
  }
  return raw;
}

/**
 * FB-95 (probe `spikes/fb95-probe`): signed out only when the CLI's provider is `firstParty`, no
 * token source is named and no API key is set; this reads these three fields and nothing else.
 * Any other shape (a signed-in account has no `tokenSource`; an expired sign-in looks the same)
 * is signed in; an answer that is no object is null (unknown).
 */
export function signedOutOf(account: unknown): boolean | null {
  const info = record(account);
  if (info === null) return null;
  return (
    info.apiProvider === "firstParty" && info.tokenSource === "none" && info.apiKeySource == null
  );
}

type NoTurnQuery = ReturnType<UsageSdk["query"]>;

/** One no-turn SDK run (no prompt, no model call) that `work` reads from; closes it after. */
function noTurnRunner(
  options: SdkUsageOptions,
  defaultTimeoutMs: number,
  settingSources: readonly string[],
) {
  const loadSdk =
    options.loadSdk ??
    (async () => (await import("@anthropic-ai/claude-agent-sdk")) as unknown as UsageSdk);
  const timeoutMs = options.timeoutMs ?? defaultTimeoutMs;
  return async <T>(work: (run: NoTurnQuery) => Promise<T>): Promise<T> => {
    const sdk = await loadSdk();
    const sessionId = options.listing.register();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // No prompt: the input never yields, so no turn (and no model call) ever starts.
    const input: AsyncIterable<never> = {
      [Symbol.asyncIterator]: () => ({
        next: () => gate.then(() => ({ done: true as const, value: undefined })),
      }),
    };
    let q: NoTurnQuery | null = null;
    let timer: NodeJS.Timeout | null = null;
    try {
      q = sdk.query({
        prompt: input,
        options: {
          cwd: options.cwd,
          sessionId,
          persistSession: false,
          settingSources: [...settingSources],
          pathToClaudeCodeExecutable:
            typeof options.claudeBin === "function" ? options.claudeBin() : options.claudeBin,
          env: cleanHostEnv(options.env ?? process.env, options.cwd),
          stderr: () => {},
        },
      });
      const run = q;
      const running = work(run);
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          run.close();
          reject(new Error("usage_timeout"));
        }, timeoutMs);
      });
      running.catch(() => {});
      return await Promise.race([running, timeout]);
    } finally {
      if (timer !== null) clearTimeout(timer);
      release();
      q?.close();
      options.listing.finish(sessionId);
    }
  };
}

export function createSdkUsage(options: SdkUsageOptions): ReadUsage {
  const now = options.now ?? Date.now;
  const runNoTurn = noTurnRunner(options, 10_000, []);
  return () =>
    runNoTurn(async (run) => {
      const ask = run.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET;
      if (typeof ask !== "function") return null;
      // Read only the plan, the auth method and the sign-in; e-mail and organisation stay in the SDK.
      const account = await run.accountInfo?.().catch(() => null);
      // With no settings loaded the SDK cannot see a sign-in kept in them: it may say "signed in",
      // never "signed out" (that answer is unknown here).
      const signedOut = signedOutOf(account);
      options.onAccount?.(signedOut === true ? null : signedOut);
      const answer = await ask.call(run, { skipBehaviors: true });
      return parseUsage(answer, account, new Date(now()).toISOString());
    });
}

/** FB-95: the same no-turn run without the usage request; about 0.1 s, no tokens. */
export function createSdkSignedOutCheck(options: SdkUsageOptions): CheckSignedOut {
  // The user's settings load: a sign-in kept there (apiKeyHelper, an env token, Bedrock) is seen.
  const runNoTurn = noTurnRunner(options, 5_000, ["user"]);
  return () => runNoTurn(async (run) => signedOutOf(await run.accountInfo?.().catch(() => null)));
}
