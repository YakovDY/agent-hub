/**
 * FB-49 P8: the Claude usage snapshot (AD-113). Pure: `RawUsage` plus the locale become the
 * localised `UsageSnapshot` the web draws verbatim, and host `rate_limit` windows merge into the
 * raw state. No account e-mail or organisation ever reaches here.
 */
import type { UsageRow, UsageSnapshot } from "@agent-hub/contract";
import type { RateLimitWindow } from "@agent-hub/session-host/protocol";
import type { RawUsage, RawWindow } from "./source.ts";

type Tone = "ok" | "warn" | "critical";
type Locale = "uk" | "en";

const DEFAULT_METER = { warning: 75, critical: 90 };
const MERGED_KEYS = new Set(["five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet"]);

export function localeOf(locale: string): Locale {
  return locale.toLowerCase().startsWith("en") ? "en" : "uk";
}

const STRINGS = {
  uk: {
    title: "Обліковий запис і використання",
    account: "Обліковий запис",
    plan: "План",
    auth: "Вхід",
    limits: "Ліміти",
    unavailable: "Ліміти плану недоступні для цього входу",
    five_hour: "Сесія (5 год)",
    weekShort: "тиж.",
    seven_day: "Тиждень",
    seven_day_opus: "Тиждень · Opus",
    seven_day_sonnet: "Тиждень · Sonnet",
    week: "Тиждень",
    firstParty: "Обліковий запис Claude",
    gateway: "Корпоративний шлюз",
  },
  en: {
    title: "Account and usage",
    account: "Account",
    plan: "Plan",
    auth: "Sign-in",
    limits: "Limits",
    unavailable: "Plan limits are not available for this sign-in",
    five_hour: "Session (5 h)",
    weekShort: "week",
    seven_day: "Week",
    seven_day_opus: "Week · Opus",
    seven_day_sonnet: "Week · Sonnet",
    week: "Week",
    firstParty: "Claude account",
    gateway: "Corporate gateway",
  },
} as const;

const PLANS: Record<string, string> = {
  max: "Max",
  pro: "Pro",
  team: "Team",
  enterprise: "Enterprise",
};

const AUTHS: Record<string, string> = {
  bedrock: "Amazon Bedrock",
  vertex: "Google Vertex AI",
  foundry: "Microsoft Foundry",
};

function planLabel(plan: string): string {
  return PLANS[plan.toLowerCase()] ?? plan.slice(0, 160);
}

function authLabel(auth: string, t: (typeof STRINGS)[Locale]): string {
  if (auth === "firstParty") return t.firstParty;
  if (auth === "gateway") return t.gateway;
  return AUTHS[auth] ?? auth.slice(0, 160);
}

function toneOf(usedPct: number, meter: { warning: number; critical: number }): Tone {
  if (usedPct >= meter.critical) return "critical";
  if (usedPct >= meter.warning) return "warn";
  return "ok";
}

function windowLabel(key: string, t: (typeof STRINGS)[Locale]): string {
  if (key.startsWith("model:")) return `${t.week} · ${key.slice(6)}`;
  return (t as Record<string, string>)[key] ?? key;
}

/** The localised snapshot; `at` is the snapshot's `fetchedAt` (the raw state's own by default). */
export function buildSnapshot(raw: RawUsage, locale: string): UsageSnapshot {
  const t = STRINGS[localeOf(locale)];
  const meter = raw.meter ?? DEFAULT_METER;
  const sections: UsageSnapshot["panel"]["sections"] = [];
  const account: UsageRow[] = [];
  if (raw.plan !== null) account.push({ kind: "text", label: t.plan, value: planLabel(raw.plan) });
  if (raw.auth !== null) {
    account.push({ kind: "text", label: t.auth, value: authLabel(raw.auth, t) });
  }
  if (account.length > 0) sections.push({ title: t.account, rows: account });

  let indicator: UsageSnapshot["indicator"];
  if (!raw.available) {
    sections.push({ title: t.limits, rows: [{ kind: "note", text: t.unavailable }] });
  } else if (raw.windows.length > 0) {
    const rows: UsageRow[] = raw.windows.map((window) => {
      const row: UsageRow = {
        kind: "bar",
        label: windowLabel(window.key, t),
        usedPct: window.usedPct,
        valueText: `${Math.round(window.usedPct)}%`,
        tone: toneOf(window.usedPct, meter),
      };
      if (window.resetsAt !== null) row.resetsAt = window.resetsAt;
      return row;
    });
    sections.push({ title: t.limits, rows: rows.slice(0, 12) });
    // FB-91: the indicator is the session (five-hour) window, whatever the week says. Only when
    // the data has no such window does it fall back to the tightest one, and then the label says
    // so ("63% тиж.") so a weekly number is never taken for the session's.
    const session = raw.windows.find((window) => window.key === "five_hour");
    let basis: RawWindow = session ?? (raw.windows[0] as RawWindow);
    if (session === undefined) {
      for (const window of raw.windows) if (window.usedPct > basis.usedPct) basis = window;
    }
    const left = Math.min(100, Math.max(0, Math.round(100 - basis.usedPct)));
    const label = session === undefined ? `${left}% ${t.weekShort}` : `${left}%`;
    indicator = { valuePct: left, label, tone: toneOf(basis.usedPct, meter) };
  }
  const snapshot: UsageSnapshot = {
    panel: { title: t.title, sections },
    fetchedAt: raw.fetchedAt,
    refreshable: true,
  };
  if (indicator !== undefined) snapshot.indicator = indicator;
  return snapshot;
}

/**
 * Merges the windows a hosted session reported into the raw state (a free update between
 * refreshes). `changed` is true only when a rounded value or a reset time differs, so a turn
 * that moved nothing visible emits nothing.
 */
export function mergeRateLimit(
  raw: RawUsage | null,
  windows: readonly RateLimitWindow[],
  at: string,
): { raw: RawUsage; changed: boolean } {
  const base: RawUsage = raw ?? {
    plan: null,
    auth: null,
    available: true,
    windows: [],
    fetchedAt: at,
  };
  const next = base.windows.map((window) => ({ ...window }));
  let changed = false;
  for (const reported of windows) {
    if (!MERGED_KEYS.has(reported.type)) continue;
    const current = next.find((window) => window.key === reported.type);
    if (current === undefined) {
      next.push({ key: reported.type, usedPct: reported.utilization, resetsAt: reported.resetsAt });
      changed = true;
      continue;
    }
    // A reported reset of null keeps the known one.
    const resetsAt = reported.resetsAt ?? current.resetsAt;
    if (Math.round(current.usedPct) !== Math.round(reported.utilization)) changed = true;
    if (current.resetsAt !== resetsAt) changed = true;
    current.usedPct = reported.utilization;
    current.resetsAt = resetsAt;
  }
  if (!changed) return { raw: base, changed: false };
  next.sort((a, b) => orderOf(a.key) - orderOf(b.key));
  // A known state keeps its availability and run time; only the windows move.
  if (raw !== null) return { raw: { ...base, windows: next }, changed: true };
  return { raw: { ...base, windows: next, fetchedAt: at }, changed: true };
}

const ORDER = ["five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet"];
function orderOf(key: string): number {
  const index = ORDER.indexOf(key);
  return index === -1 ? ORDER.length : index;
}
