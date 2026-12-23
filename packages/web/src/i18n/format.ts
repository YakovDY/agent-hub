// Locale formatting of the web client (FB-1): every user-visible date, time, number and duration
// goes through here, always with `uk-UA`, never the browser's default locale.

const LOCALE = "uk-UA";

const DATE_TIME = new Intl.DateTimeFormat(LOCALE, { dateStyle: "medium", timeStyle: "short" });
const DATE = new Intl.DateTimeFormat(LOCALE, { dateStyle: "medium" });
const TIME = new Intl.DateTimeFormat(LOCALE, { hour: "2-digit", minute: "2-digit" });
const TIME_SECONDS = new Intl.DateTimeFormat(LOCALE, { timeStyle: "medium" });
const NUMBER = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 2 });
const ONE_DECIMAL = new Intl.NumberFormat(LOCALE, {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});
const INTEGER = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 0 });

type At = string | number | Date;

function toDate(at: At): Date {
  return at instanceof Date ? at : new Date(at);
}

/** "6 груд. 2026 р., 14:05". */
export function formatDateTime(at: At): string {
  return DATE_TIME.format(toDate(at));
}

const DAY_LONG = new Intl.DateTimeFormat(LOCALE, { day: "numeric", month: "long" });

/** "21 грудня". */
export function formatDayLong(at: At): string {
  return DAY_LONG.format(toDate(at));
}

/** "21 грудня 2025" (without the "р." of the locale). */
export function formatDayLongYear(at: At): string {
  const date = toDate(at);
  return `${DAY_LONG.format(date)} ${date.getFullYear()}`;
}

/** "23 грудня 2026, 14:05:09". */
export function formatFullDateTime(at: At): string {
  return `${formatDayLongYear(at)}, ${TIME_SECONDS.format(toDate(at))}`;
}

/** "6 груд. 2026 р.". */
export function formatDate(at: At): string {
  return DATE.format(toDate(at));
}

/** "14:05". */
export function formatTime(at: At): string {
  return TIME.format(toDate(at));
}

/** "14:05:09". */
export function formatTimeSeconds(at: At): string {
  return TIME_SECONDS.format(toDate(at));
}

/** "12 345,67" (two decimals at most). */
export function formatNumber(value: number): string {
  return NUMBER.format(value);
}

/** "12 346" (whole number). */
export function formatInteger(value: number): string {
  return INTEGER.format(value);
}

/** A span of seconds as the largest whole unit: "12 с", "5 хв", "3 год", "2 д". */
export function formatElapsed(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return `${s} с`;
  if (s < 3600) return `${Math.floor(s / 60)} хв`;
  if (s < 86_400) return `${Math.floor(s / 3600)} год`;
  return `${Math.floor(s / 86_400)} д`;
}

/** Time since `since` (ISO or epoch ms) at `now` (epoch ms): "3 хв тому". */
export function formatAgo(since: string | number, now: number): string {
  const from = typeof since === "number" ? since : Date.parse(since);
  return `${formatElapsed((now - from) / 1000)} тому`;
}

/** A duration in milliseconds as minutes and seconds: "2 хв 5 с", "45 с", "1 год 3 хв". */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return minutes > 0 ? `${hours} год ${minutes} хв` : `${hours} год`;
  if (minutes > 0) return seconds > 0 ? `${minutes} хв ${seconds} с` : `${minutes} хв`;
  return `${seconds} с`;
}

/** Megabytes with one decimal: "1,5 МБ". */
export function formatMegabytes(bytes: number): string {
  return `${ONE_DECIMAL.format(bytes / 1_000_000)} МБ`;
}

/** Like `formatElapsed`, but in minutes up to a day: "64 хв" (how long a call has been open). */
export function formatElapsedMinutes(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return `${s} с`;
  if (s < 86_400) return `${Math.floor(s / 60)} хв`;
  return `${Math.floor(s / 86_400)} д`;
}

const SHORT_DATE_TIME = new Intl.DateTimeFormat(LOCALE, {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

/** "6 груд., 14:05" (no year: a list of recent messages). */
export function formatShortDateTime(at: At): string {
  return SHORT_DATE_TIME.format(toDate(at));
}

const DAY_HEADING = new Intl.DateTimeFormat(LOCALE, {
  weekday: "short",
  day: "numeric",
  month: "short",
});
const DAY_MONTH = new Intl.DateTimeFormat(LOCALE, { day: "numeric", month: "short" });

/** "пн, 12 груд." (a day-group header for a day older than yesterday). */
export function formatDayHeading(at: At): string {
  return DAY_HEADING.format(toDate(at));
}

/** "12 груд." (a row's date when it is older than yesterday). */
export function formatDayMonth(at: At): string {
  return DAY_MONTH.format(toDate(at));
}

const HOUR_STAMP = new Intl.DateTimeFormat(LOCALE, {
  weekday: "short",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});
const WEEKDAY = new Intl.DateTimeFormat(LOCALE, { weekday: "short" });

/** "вт, 16 груд., 14:00": a chart tooltip's hour. */
export function formatHourStamp(at: At): string {
  return HOUR_STAMP.format(toDate(at));
}

/** "пн": a weekday axis tick. */
export function formatWeekday(at: At): string {
  return WEEKDAY.format(toDate(at));
}
