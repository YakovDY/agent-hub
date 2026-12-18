/** FB-49 P8: the Claude usage source, snapshot builder, merge and state (synthetic data only). */
import { UsageSnapshot } from "@agent-hub/contract";
import { createLogger } from "@agent-hub/core/internal/log";
import { describe, expect, it } from "vitest";
import { ListingSessions } from "../commands/listing.ts";
import { ClaudeUsage, USAGE_RESTORE_MAX_AGE_MS } from "./service.ts";
import { buildSnapshot, mergeRateLimit } from "./snapshot.ts";
import { createSdkUsage, parseUsage, type RawUsage, type UsageSdk } from "./source.ts";

const AT = "2026-12-17T20:00:00.000Z";

const ANSWER = {
  subscription_type: "max",
  rate_limits_available: true,
  rate_limits: {
    five_hour: { utilization: 43, resets_at: "2026-12-18T00:20:00+00:00" },
    seven_day: { utilization: 18, resets_at: "2026-12-23T05:00:00+00:00" },
    seven_day_opus: null,
    model_scoped: [{ display_name: "Fable", utilization: 0, resets_at: "2026-12-23T05:00:00Z" }],
    meter: { show_from: 70, warning: 75, critical: 90 },
  },
};
const ACCOUNT = {
  email: "someone@example.test",
  organization: "Synthetic Org",
  subscriptionType: "Claude Max",
  apiProvider: "firstParty",
};

describe("parseUsage", () => {
  it("keeps windows, plan and auth, and never the e-mail or organisation", () => {
    const raw = parseUsage(ANSWER, ACCOUNT, AT);
    expect(raw.windows.map((w) => w.key)).toEqual(["five_hour", "seven_day", "model:Fable"]);
    expect(raw.windows[0]).toEqual({
      key: "five_hour",
      usedPct: 43,
      resetsAt: "2026-12-18T00:20:00.000Z",
    });
    expect(raw).toMatchObject({ plan: "max", auth: "firstParty", available: true });
    expect(raw.meter).toEqual({ warning: 75, critical: 90 });
    expect(JSON.stringify(raw)).not.toMatch(/example\.test|Synthetic Org/);
  });
});

describe("parseUsage precision", () => {
  it("prefers utilization_precise", () => {
    const raw = parseUsage(
      {
        rate_limits_available: true,
        rate_limits: { five_hour: { utilization: 43, utilization_precise: 42.1 } },
      },
      null,
      AT,
    );
    expect(raw.windows[0]?.usedPct).toBe(42.1);
  });
});

describe("buildSnapshot", () => {
  const raw = parseUsage(ANSWER, ACCOUNT, AT);
  it("shows the share left of the session window", () => {
    const snapshot = buildSnapshot(raw, "uk");
    expect(UsageSnapshot.safeParse(snapshot).success).toBe(true);
    expect(snapshot.indicator).toEqual({ valuePct: 57, label: "57%", tone: "ok" });
    expect(snapshot.panel.sections[0]).toEqual({
      title: "Обліковий запис",
      rows: [
        { kind: "text", label: "План", value: "Max" },
        { kind: "text", label: "Вхід", value: "Обліковий запис Claude" },
      ],
    });
    const bars = snapshot.panel.sections[1]?.rows ?? [];
    expect(bars.map((row) => (row.kind === "bar" ? row.label : ""))).toEqual([
      "Сесія (5 год)",
      "Тиждень",
      "Тиждень · Fable",
    ]);
    expect(snapshot.fetchedAt).toBe(AT);
    expect(snapshot.refreshable).toBe(true);
  });
  it("takes the session window only: 8% used and a 37% week gives 92%", () => {
    const calm = {
      ...raw,
      windows: [
        { key: "five_hour", usedPct: 8, resetsAt: null },
        { key: "seven_day", usedPct: 37, resetsAt: null },
      ],
    };
    expect(buildSnapshot(calm, "uk").indicator).toEqual({ valuePct: 92, label: "92%", tone: "ok" });
  });
  it("a critical week changes neither the session value nor its tone; the panel lists both", () => {
    const hotWeek = {
      ...raw,
      windows: [
        { key: "five_hour", usedPct: 8, resetsAt: null },
        { key: "seven_day", usedPct: 95, resetsAt: null },
      ],
    };
    const snapshot = buildSnapshot(hotWeek, "uk");
    expect(snapshot.indicator).toEqual({ valuePct: 92, label: "92%", tone: "ok" });
    expect(snapshot.panel.sections.at(-1)?.rows).toHaveLength(2);
  });
  it("falls back to the tightest window with a labelled value when there is no session window", () => {
    const weekOnly = {
      ...raw,
      windows: [
        { key: "seven_day", usedPct: 37, resetsAt: null },
        { key: "model:Fable", usedPct: 20, resetsAt: null },
      ],
    };
    const uk = buildSnapshot(weekOnly, "uk");
    expect(uk.indicator).toEqual({ valuePct: 63, label: "63% тиж.", tone: "ok" });
    expect(UsageSnapshot.safeParse(uk).success).toBe(true);
    expect(buildSnapshot(weekOnly, "en").indicator?.label).toBe("63% week");
  });
  it("uses English for an en locale and the server meter for tones", () => {
    const hot = { ...raw, windows: [{ key: "five_hour", usedPct: 92, resetsAt: null }] };
    const snapshot = buildSnapshot(hot, "en-US");
    expect(snapshot.panel.title).toBe("Account and usage");
    expect(snapshot.indicator).toEqual({ valuePct: 8, label: "8%", tone: "critical" });
    const warm = { ...hot, windows: [{ key: "five_hour", usedPct: 80, resetsAt: null }] };
    expect(buildSnapshot(warm, "uk").indicator?.tone).toBe("warn");
  });
  it("has no indicator when plan limits are not available", () => {
    const snapshot = buildSnapshot({ ...raw, available: false, windows: [] }, "uk");
    expect(snapshot.indicator).toBeUndefined();
    expect(JSON.stringify(snapshot)).toContain("Ліміти плану недоступні");
    expect(UsageSnapshot.safeParse(snapshot).success).toBe(true);
  });
});

describe("mergeRateLimit", () => {
  const raw = parseUsage(ANSWER, ACCOUNT, AT);
  const frame = (utilization: number, resetsAt: string | null = "2026-12-18T00:20:00.000Z") => [
    { type: "five_hour", utilization, resetsAt, status: "allowed" },
  ];
  it("reports a change only for a rounded value or reset difference", () => {
    expect(mergeRateLimit(raw, frame(43.2), "t").changed).toBe(false);
    const moved = mergeRateLimit(raw, frame(45), "2026-12-17T21:00:00.000Z");
    expect(moved.changed).toBe(true);
    expect(moved.raw.windows[0]?.usedPct).toBe(45);
    expect(moved.raw.fetchedAt).toBe(raw.fetchedAt);
    expect(mergeRateLimit(raw, frame(43, "2026-12-18T05:20:00.000Z"), "t").changed).toBe(true);
  });
  it("keeps availability and run time of a known state; an unavailable one stays without indicator", () => {
    const off = { ...raw, available: false, windows: [], fetchedAt: "2026-12-17T01:00:00.000Z" };
    const merged = mergeRateLimit(off, frame(42), AT);
    expect(merged.raw.available).toBe(false);
    expect(merged.raw.fetchedAt).toBe(off.fetchedAt);
    expect(buildSnapshot(merged.raw, "uk").indicator).toBeUndefined();
  });
  it("builds a state from nothing and ignores unknown window types", () => {
    const fresh = mergeRateLimit(null, frame(42), AT);
    expect(fresh.changed).toBe(true);
    expect(buildSnapshot(fresh.raw, "uk").indicator?.valuePct).toBe(58);
    const other = mergeRateLimit(
      null,
      [{ type: "overage", utilization: 10, resetsAt: null, status: null }],
      AT,
    );
    expect(other.changed).toBe(false);
  });
});

function fakeSdk(opts: { method?: boolean; fail?: boolean; hang?: boolean } = {}) {
  const seen: Array<{ options: Record<string, unknown>; closed: number; asked: unknown[] }> = [];
  const sdk: UsageSdk = {
    query(params) {
      const entry = { options: params.options, closed: 0, asked: [] as unknown[] };
      seen.push(entry);
      const q: ReturnType<UsageSdk["query"]> = {
        accountInfo: async () => ACCOUNT,
        close: () => {
          entry.closed += 1;
        },
      };
      if (opts.method !== false) {
        q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET = async (o) => {
          entry.asked.push(o);
          if (opts.hang) return new Promise(() => {});
          if (opts.fail) throw new Error("boom");
          return ANSWER;
        };
      }
      return q;
    },
  };
  return { sdk, seen };
}

describe("createSdkUsage", () => {
  it("runs a no-turn query with no settings, no persistence and a registered id", async () => {
    const { sdk, seen } = fakeSdk();
    const listing = new ListingSessions();
    const read = createSdkUsage({
      claudeBin: "/bin/claude",
      cwd: "/state",
      listing,
      env: { PATH: "/bin", CLAUDE_CODE_SESSION_ID: "x" },
      loadSdk: async () => sdk,
      now: () => Date.parse(AT),
    });
    const raw = await read();
    expect(raw?.fetchedAt).toBe(AT);
    const run = seen[0];
    expect(run?.options).toMatchObject({
      cwd: "/state",
      persistSession: false,
      settingSources: [],
      pathToClaudeCodeExecutable: "/bin/claude",
    });
    expect(run?.asked).toEqual([{ skipBehaviors: true }]);
    expect(run?.closed).toBeGreaterThan(0);
    expect(listing.has(run?.options.sessionId as string)).toBe(true);
    expect(Object.keys(run?.options.env as object)).not.toContain("CLAUDE_CODE_SESSION_ID");
  });
  it("answers null when the SDK has no usage method", async () => {
    const { sdk, seen } = fakeSdk({ method: false });
    const read = createSdkUsage({
      claudeBin: "c",
      cwd: "/s",
      listing: new ListingSessions(),
      loadSdk: async () => sdk,
    });
    expect(await read()).toBeNull();
    expect(seen[0]?.closed).toBeGreaterThan(0);
  });
  it("throws on an error and on a timeout, closing the run", async () => {
    const failing = fakeSdk({ fail: true });
    const read = createSdkUsage({
      claudeBin: "c",
      cwd: "/s",
      listing: new ListingSessions(),
      loadSdk: async () => failing.sdk,
    });
    await expect(read()).rejects.toThrow("boom");
    expect(failing.seen[0]?.closed).toBeGreaterThan(0);
    const hanging = fakeSdk({ hang: true });
    const slow = createSdkUsage({
      claudeBin: "c",
      cwd: "/s",
      listing: new ListingSessions(),
      loadSdk: async () => hanging.sdk,
      timeoutMs: 20,
    });
    await expect(slow()).rejects.toThrow("usage_timeout");
    expect(hanging.seen[0]?.closed).toBeGreaterThan(0);
  });
});

describe("ClaudeUsage", () => {
  const log = createLogger({ dir: null, mirrorToStderr: false });
  function make(read: () => Promise<RawUsage | null>, now = () => Date.parse(AT)) {
    const emitted: UsageSnapshot[] = [];
    const stored: Array<RawUsage | null> = [];
    const usage = new ClaudeUsage({
      read,
      emit: (s) => emitted.push(s),
      persist: (r) => stored.push(r),
      log,
      now,
    });
    return { usage, emitted, stored };
  }
  const raw = parseUsage(ANSWER, ACCOUNT, AT);

  it("refresh stores the raw state and returns the snapshot; null clears", async () => {
    let next: RawUsage | null = raw;
    const { usage, stored } = make(async () => next);
    expect((await usage.refresh())?.indicator?.valuePct).toBe(57);
    expect(stored).toEqual([raw]);
    next = null;
    expect(await usage.refresh()).toBeNull();
    expect(usage.snapshot()).toBeNull();
  });
  it("a failed refresh throws and keeps the state", async () => {
    let fail = false;
    const { usage } = make(async () => {
      if (fail) throw new Error("x");
      return raw;
    });
    await usage.refresh();
    fail = true;
    await expect(usage.refresh()).rejects.toThrow();
    expect(usage.snapshot()?.indicator?.valuePct).toBe(57);
  });
  it("host reports emit only on a visible change", async () => {
    const { usage, emitted } = make(async () => raw);
    await usage.refresh();
    const win = (utilization: number) => [
      { type: "five_hour", utilization, resetsAt: "2026-12-18T00:20:00.000Z", status: null },
    ];
    usage.hostReported(win(43.1), AT);
    expect(emitted).toHaveLength(0);
    usage.hostReported(win(60), AT);
    expect(emitted).toHaveLength(1);
    expect(emitted[0]?.indicator?.valuePct).toBe(40);
  });
  it("restores a stored state younger than 6 h and ignores older or malformed", () => {
    const young = make(async () => null);
    expect(young.usage.restore(raw)?.indicator?.valuePct).toBe(57);
    const old = make(
      async () => null,
      () => Date.parse(AT) + USAGE_RESTORE_MAX_AGE_MS + 1,
    );
    expect(old.usage.restore(raw)).toBeNull();
    expect(young.usage.restore({ nope: 1 })).toBeNull();
    expect(young.usage.restore(undefined)).toBeNull();
  });
});
