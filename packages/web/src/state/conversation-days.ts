/**
 * FB-109: which day divider goes before which part of the conversation, by the device's local
 * calendar. Pure; dates are built from calendar fields, never by adding 24 h, so a day with a
 * clock change is still one day.
 */
import type { ItemGroup } from "./conversation-groups.ts";

/** "2026-12-23": the local calendar day of a moment. */
export function localDayKey(at: string | number | Date): string {
  const date = new Date(at);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/** Local noon of a day key: a moment safely inside that day. */
export function dayDate(dayKey: string): Date {
  const [year = 0, month = 1, day = 1] = dayKey.split("-").map(Number);
  return new Date(year, month - 1, day, 12);
}

export function previousDayKey(dayKey: string): string {
  const date = dayDate(dayKey);
  date.setDate(date.getDate() - 1);
  return localDayKey(date);
}

/** The next local midnight after `now` (epoch ms). */
export function nextLocalMidnight(now: number): number {
  const date = new Date(now);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime();
}

export interface DayedGroup {
  group: ItemGroup;
  /** The day to announce before this group; null when its day already has a divider. */
  day: string | null;
}

/**
 * `groups` are all the loaded visible items (`groupItems` of the whole held list), so a day has
 * one divider however many pages it spans: an older page moves it up. An "Actions" group is
 * never split, and counts for the day of its first item with a time; an item without a time
 * never opens a day. Only a day later than every one before it opens.
 */
export function withDays(groups: readonly ItemGroup[]): DayedGroup[] {
  // "2026-12-23" keys compare as dates; times out of order never bring an earlier day back.
  let newest = "";
  return groups.map((group) => {
    const at =
      group.type === "item" ? group.item.at : group.items.find((item) => item.at !== null)?.at;
    if (at === null || at === undefined) return { group, day: null };
    const day = localDayKey(at);
    if (day <= newest) return { group, day: null };
    newest = day;
    return { group, day };
  });
}
