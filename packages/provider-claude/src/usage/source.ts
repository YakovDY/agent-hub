/**
 * FB-49 P8: the Claude usage source. A no-turn SDK run (no prompt, so no model call, spike
 * `spikes/p8-probe`) asks the CLI for the plan's limits with the SDK's experimental usage
 * request; about 0.5 s, no tokens. The run loads no settings (no hooks fire), persists nothing
 * and starts in the hub's state folder; its session id is registered in `ListingSessions` so a
 * stray hook or poll row never reaches the roster.
 *
 * `AccountInfo.email` and `organization` are never read: only the plan and the auth method
 * leave this file. A missing method is "no data" (`null`); an error or a timeout throws and the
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
  claudeBin: string;
  /** The hub's state folder: neutral, holds no project. */
  cwd: string;
  listing: ListingSessions;
  env?: NodeJS.ProcessEnv;
  loadSdk?: () => Promise<UsageSdk>;
  timeoutMs?: number;
  now?: () => number;
}

export type ReadUsage = () => Promise<RawUsage | null>;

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

export function createSdkUsage(options: SdkUsageOptions): ReadUsage {
  const loadSdk =
    options.loadSdk ??
    (async () => (await import("@anthropic-ai/claude-agent-sdk")) as unknown as UsageSdk);
  const timeoutMs = options.timeoutMs ?? 10_000;
  const now = options.now ?? Date.now;
  return async () => {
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
    let q: ReturnType<UsageSdk["query"]> | null = null;
    let timer: NodeJS.Timeout | null = null;
    try {
      q = sdk.query({
        prompt: input,
        options: {
          cwd: options.cwd,
          sessionId,
          persistSession: false,
          settingSources: [],
          pathToClaudeCodeExecutable: options.claudeBin,
          env: cleanHostEnv(options.env ?? process.env, options.cwd),
          stderr: () => {},
        },
      });
      const run = q;
      const ask = run.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET;
      if (typeof ask !== "function") return null;
      const work = (async () => {
        // Read only the plan and the auth method; e-mail and organisation stay in the SDK.
        const account = await run.accountInfo?.().catch(() => null);
        const answer = await ask.call(run, { skipBehaviors: true });
        return parseUsage(answer, account, new Date(now()).toISOString());
      })();
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          run.close();
          reject(new Error("usage_timeout"));
        }, timeoutMs);
      });
      work.catch(() => {});
      return await Promise.race([work, timeout]);
    } finally {
      if (timer !== null) clearTimeout(timer);
      release();
      q?.close();
      options.listing.finish(sessionId);
    }
  };
}
