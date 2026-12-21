/** FB-95: the alert of an error code, the account state and its answer for `launch.describe`. */
import { describe, expect, it, vi } from "vitest";
import { ACCOUNT_FRESH_MS, ACCOUNT_REUSE_MS, alertOfError, ClaudeAccount } from "./account.ts";
import { ListingSessions } from "./commands/listing.ts";
import {
  createSdkSignedOutCheck,
  createSdkUsage,
  signedOutOf,
  type UsageSdk,
} from "./usage/source.ts";

describe("alertOfError", () => {
  it("names the cause of an account error and leaves every other code generic", () => {
    expect(alertOfError("authentication_failed")).toBe("signed_out");
    for (const code of [
      "oauth_org_not_allowed",
      "account_on_hold",
      "verification_required",
      "billing_error",
      "cloud_credential_error",
    ]) {
      expect(alertOfError(code)).toBe("account_problem");
    }
    for (const code of ["rate_limit", "server_error", "", null, undefined]) {
      expect(alertOfError(code)).toBe("turn_error");
    }
  });
});

describe("signedOutOf", () => {
  it("is signed out only for firstParty, tokenSource none and no API key", () => {
    expect(signedOutOf({ tokenSource: "none", apiProvider: "firstParty" })).toBe(true);
    expect(
      signedOutOf({ tokenSource: "none", apiProvider: "firstParty", apiKeySource: "env" }),
    ).toBe(false);
    expect(signedOutOf({ apiProvider: "firstParty", subscriptionType: "Claude Max" })).toBe(false);
    expect(signedOutOf({ tokenSource: "none", apiProvider: "bedrock" })).toBe(false);
    expect(signedOutOf({ tokenSource: "none" })).toBe(false);
    expect(signedOutOf({})).toBe(false);
    expect(signedOutOf(null)).toBeNull();
    expect(signedOutOf("x")).toBeNull();
  });
});

function account(results: Array<boolean | null | "throw">, now: { t: number }) {
  const check = vi.fn(async () => {
    const next = results.shift();
    if (next === "throw") throw new Error("boom");
    return next ?? null;
  });
  const onSignedIn = vi.fn();
  const a = new ClaudeAccount({ check, onSignedIn, now: () => now.t, waitMs: 30 });
  return { a, check, onSignedIn };
}

describe("ClaudeAccount", () => {
  it("waits for a check when unknown and says signed out", async () => {
    const { a, check } = account([true], { t: 1000 });
    expect(await a.isSignedOut()).toBe(true);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("shares one check between callers and reuses a young signed-out answer", async () => {
    const now = { t: 1000 };
    const { a, check } = account([true, true], now);
    await Promise.all([a.isSignedOut(), a.isSignedOut()]);
    expect(check).toHaveBeenCalledTimes(1);
    now.t += ACCOUNT_REUSE_MS - 1;
    expect(await a.isSignedOut()).toBe(true);
    expect(check).toHaveBeenCalledTimes(1);
    now.t += 2;
    expect(await a.isSignedOut()).toBe(true);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it("answers at once when signed in and re-checks in the background after 60 s", async () => {
    const now = { t: 1000 };
    const { a, check } = account([false, true], now);
    expect(await a.isSignedOut()).toBe(false);
    expect(await a.isSignedOut()).toBe(false);
    expect(check).toHaveBeenCalledTimes(1);
    now.t += ACCOUNT_FRESH_MS + 1;
    expect(await a.isSignedOut()).toBe(false); // the old answer, no wait
    await vi.waitFor(() => expect(check).toHaveBeenCalledTimes(2));
    await vi.waitFor(async () => expect(await a.isSignedOut()).toBe(true));
  });

  it("never waits longer than the limit and treats an error or no answer as not signed out", async () => {
    const now = { t: 1000 };
    const hang = new ClaudeAccount({
      check: () => new Promise(() => {}),
      onSignedIn: () => {},
      now: () => now.t,
      waitMs: 20,
    });
    const started = Date.now();
    expect(await hang.isSignedOut()).toBe(false);
    expect(Date.now() - started).toBeLessThan(500);
    const { a } = account(["throw"], now);
    expect(await a.isSignedOut()).toBe(false);
  });

  it("a turn that failed signed out marks the account until a turn ends well", async () => {
    const now = { t: 1000 };
    const { a } = account([false], now);
    a.report(false);
    expect(await a.isSignedOut()).toBe(false);
    a.turnFailed("turn_error");
    expect(await a.isSignedOut()).toBe(false);
    a.turnFailed("signed_out");
    expect(await a.isSignedOut()).toBe(true);
    a.turnEndedWell();
    expect(await a.isSignedOut()).toBe(false);
  });

  it("tells when the account goes from signed out to signed in, a failed check in between included", () => {
    const { a, onSignedIn } = account([], { t: 1000 });
    a.report(false);
    a.report(true);
    expect(onSignedIn).not.toHaveBeenCalled();
    a.report(null); // a failed check keeps what is known
    a.report(false);
    expect(onSignedIn).toHaveBeenCalledTimes(1);
    a.report(false);
    expect(onSignedIn).toHaveBeenCalledTimes(1);
  });

  it("a failed check does not turn a known signed-out state into unknown", async () => {
    const now = { t: 1000 };
    const { a } = account([true, null], now);
    expect(await a.isSignedOut()).toBe(true);
    now.t += ACCOUNT_REUSE_MS + 1;
    expect(await a.isSignedOut()).toBe(true);
  });
});

function sdkWith(account: unknown) {
  const seen: Array<{ options: Record<string, unknown>; closed: number; asked: number }> = [];
  const sdk: UsageSdk = {
    query(params) {
      const entry = { options: params.options, closed: 0, asked: 0 };
      seen.push(entry);
      return {
        accountInfo: async () => account,
        usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => {
          entry.asked += 1;
          return {};
        },
        close: () => {
          entry.closed += 1;
        },
      };
    },
  };
  return { sdk, seen };
}

describe("the account reading of the no-turn runs", () => {
  const OUT = {
    email: "x@example.test",
    organization: "Org",
    tokenSource: "none",
    apiProvider: "firstParty",
  };

  it("the light check asks accountInfo only, with no settings and a registered id", async () => {
    const { sdk, seen } = sdkWith(OUT);
    const listing = new ListingSessions();
    const check = createSdkSignedOutCheck({
      claudeBin: "/bin/claude",
      cwd: "/state",
      listing,
      env: { PATH: "/bin", CLAUDE_CONFIG_DIR: "/profile" },
      loadSdk: async () => sdk,
    });
    expect(await check()).toBe(true);
    expect(seen[0]?.asked).toBe(0);
    expect(seen[0]?.closed).toBeGreaterThan(0);
    // The user's settings load (a sign-in can live there); the project's never do.
    expect(seen[0]?.options).toMatchObject({ persistSession: false, settingSources: ["user"] });
    expect(seen[0]?.options.env).toMatchObject({ CLAUDE_CONFIG_DIR: "/profile" });
    expect(listing.has(seen[0]?.options.sessionId as string)).toBe(true);
  });

  it("the usage run reports a signed-in account, and never signed out", async () => {
    const { sdk } = sdkWith({ apiProvider: "firstParty", subscriptionType: "Claude Max" });
    const reported: Array<boolean | null> = [];
    await createSdkUsage({
      claudeBin: "c",
      cwd: "/s",
      listing: new ListingSessions(),
      loadSdk: async () => sdk,
      onAccount: (signedOut) => reported.push(signedOut),
    })();
    expect(reported).toEqual([false]);
  });

  it("the usage run reports the sign-in too, and only a code leaves", async () => {
    const { sdk, seen } = sdkWith(OUT);
    const reported: Array<boolean | null> = [];
    const read = createSdkUsage({
      claudeBin: "c",
      cwd: "/s",
      listing: new ListingSessions(),
      loadSdk: async () => sdk,
      onAccount: (signedOut) => reported.push(signedOut),
    });
    const raw = await read();
    // Its `none` is unknown (no settings loaded): never "signed out".
    expect(reported).toEqual([null]);
    expect(seen[0]?.options).toMatchObject({ settingSources: [] });
    expect(JSON.stringify(raw)).not.toMatch(/example\.test|Org/);
  });
});
