// FB-74: ISO week helpers of the metrics page. The core reads UTC weeks ("2026-W51", Monday to
// Sunday), so every calculation here is UTC too.

const WEEK = /^(\d{4})-W(\d{2})$/;
const DAY = 86_400_000;

const MONTH = new Intl.DateTimeFormat("uk-UA", { month: "short", timeZone: "UTC" });

/** Monday 00:00 UTC of ISO week 1 of `year` (the week holding 4 January). */
function weekOneStart(year: number): number {
  const jan4 = Date.UTC(year, 0, 4);
  const weekday = (new Date(jan4).getUTCDay() + 6) % 7;
  return jan4 - weekday * DAY;
}

/** Monday 00:00 UTC of the week, or null when it is not a valid `YYYY-Www` (week 01 to 53). */
export function weekStart(week: string): number | null {
  const match = WEEK.exec(week);
  if (!match) return null;
  const year = Number(match[1]);
  const number = Number(match[2]);
  if (number < 1 || number > 53) return null;
  const start = weekOneStart(year) + (number - 1) * 7 * DAY;
  // Week 53 exists only in some years.
  return weekIdOf(start) === week ? start : null;
}

function weekIdOf(mondayMs: number): string {
  // The ISO year is the year of the week's Thursday.
  const thursday = new Date(mondayMs + 3 * DAY);
  const year = thursday.getUTCFullYear();
  const number = Math.round((mondayMs - weekOneStart(year)) / (7 * DAY)) + 1;
  return `${year}-W${String(number).padStart(2, "0")}`;
}

/** The ISO week that holds `at`. */
export function isoWeekOf(at: Date): string {
  const day = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate());
  const monday = day - ((new Date(day).getUTCDay() + 6) % 7) * DAY;
  return weekIdOf(monday);
}

/** The week `delta` weeks away; an invalid input stays as it was. */
export function shiftWeek(week: string, delta: number): string {
  const start = weekStart(week);
  return start === null ? week : weekIdOf(start + delta * 7 * DAY);
}

/** "14–20 груд. 2026", "30 лист. – 6 груд. 2026" or with both years across New Year. */
export function formatWeekRange(week: string): string {
  const start = weekStart(week);
  if (start === null) return week;
  const from = new Date(start);
  const to = new Date(start + 6 * DAY);
  const [d1, d2] = [from.getUTCDate(), to.getUTCDate()];
  const [m1, m2] = [MONTH.format(from), MONTH.format(to)];
  const [y1, y2] = [from.getUTCFullYear(), to.getUTCFullYear()];
  if (y1 !== y2) return `${d1} ${m1} ${y1} – ${d2} ${m2} ${y2}`;
  if (from.getUTCMonth() === to.getUTCMonth()) return `${d1}–${d2} ${m2} ${y2}`;
  return `${d1} ${m1} – ${d2} ${m2} ${y2}`;
}
