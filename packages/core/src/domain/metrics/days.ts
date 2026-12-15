/**
 * Day buckets of a weekly read (FB-74): the seven calendar days of the ISO week starting at
 * `from` (Monday 00:00 UTC), each row placed by the Mac's local date. A row whose local date
 * falls just outside the week (the UTC week edge in a non-UTC zone) joins the nearest day,
 * so the totals of the days always equal the week's totals.
 */
const DAY_MS = 24 * 60 * 60 * 1000;

const pad = (value: number): string => String(value).padStart(2, "0");

/** `YYYY-MM-DD` of the local calendar day holding `at`. */
export function localDate(at: number): string {
  const d = new Date(at);
  return `${String(d.getFullYear()).padStart(4, "0")}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The seven dates `YYYY-MM-DD` of the ISO week starting at `from`, Monday first. */
export function weekDates(from: number): string[] {
  return Array.from({ length: 7 }, (_, i) =>
    new Date(from + i * DAY_MS).toISOString().slice(0, 10),
  );
}

/** Index 0…6 of the day `at` belongs to (local date, clamped into the week). */
export function dayIndexOf(dates: readonly string[], at: number): number {
  const date = localDate(at);
  const first = dates[0] ?? date;
  if (date <= first) return 0;
  const index = dates.indexOf(date);
  return index === -1 ? dates.length - 1 : index;
}
