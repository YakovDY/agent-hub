/** FB-49 P8: the texts the web formats itself in the usage panel (times only). Pure. */
import type { UsageRow } from "@agent-hub/contract";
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

export type BarRow = Extract<UsageRow, { kind: "bar" }>;
