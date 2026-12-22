/** FB-49 P8: the texts the web formats itself in the usage panel (times only). Pure. */
import type { UsageRow, UsageSnapshot } from "@agent-hub/contract";
import { t } from "../i18n/uk.ts";

function clock(date: Date): string {
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

const DAY_MONTH = new Intl.DateTimeFormat("uk", { day: "numeric", month: "short" });

function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/** "3 год 5 хв" style distance, at least "1 хв". */
function distance(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  const min = t("usage.unit.min");
  const hour = t("usage.unit.hour");
  if (minutes < 60) return `${minutes} ${min}`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const rest = minutes % 60;
    return rest === 0 || hours >= 10 ? `${hours} ${hour}` : `${hours} ${hour} ${rest} ${min}`;
  }
  return `${Math.floor(hours / 24)} ${t("usage.unit.day")}`;
}

/** "скидається через 3 год · 07:00" (with the date when it is not today); "" when passed. */
export function resetText(resetsAt: string, now: number): string {
  const at = new Date(resetsAt);
  const ms = at.getTime() - now;
  if (Number.isNaN(ms)) return "";
  if (ms <= 0) return t("usage.resetPassed");
  const when = sameDay(at, new Date(now)) ? clock(at) : `${DAY_MONTH.format(at)}, ${clock(at)}`;
  return t("usage.resetsIn", { distance: distance(ms), when });
}

/** "оновлено 2 хв тому". */
export function updatedText(fetchedAt: string, now: number): string {
  const ms = now - Date.parse(fetchedAt);
  if (Number.isNaN(ms)) return "";
  if (ms < 60_000) return t("usage.updatedNow");
  return t("usage.updated", { ago: distance(ms) });
}

/** Two hubs read one account at different moments and clocks: their reset times differ a little. */
const RESET_TOLERANCE_MS = 60_000;

function resetTimes(snapshot: UsageSnapshot): number[] | null {
  const bars = snapshot.panel.sections.flatMap((section) =>
    section.rows.flatMap((row) => (row.kind === "bar" ? [row] : [])),
  );
  const times = bars.map((row) => Date.parse(row.resetsAt ?? ""));
  return times.length === 0 || times.some(Number.isNaN) ? null : times;
}

/** Equal reset times in every bar row: the same account's limits (FB-83 design 2.4). */
function sameLimits(a: UsageSnapshot, b: UsageSnapshot): boolean {
  const first = resetTimes(a);
  const second = resetTimes(b);
  return (
    first !== null &&
    second !== null &&
    first.length === second.length &&
    first.every((at, i) => Math.abs(at - (second[i] ?? 0)) <= RESET_TOLERANCE_MS)
  );
}

/**
 * FB-83 R7: with one account on two computers, the newer of their readings is drawn in the chats
 * of both. Whether it can be refreshed stays the chat's own provider's.
 */
export function newestUsage(
  own: UsageSnapshot,
  others: readonly (UsageSnapshot | null | undefined)[],
): UsageSnapshot {
  let newest = own;
  for (const other of others) {
    if (other?.indicator && Date.parse(other.fetchedAt) > Date.parse(newest.fetchedAt)) {
      if (sameLimits(own, other)) newest = other;
    }
  }
  return newest === own ? own : { ...newest, refreshable: own.refreshable };
}

export type BarRow = Extract<UsageRow, { kind: "bar" }>;
