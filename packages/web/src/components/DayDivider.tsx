/** FB-109: the centred day line before the first item of a local day. */
import { formatDayLong, formatDayLongYear } from "../i18n/format.ts";
import { t } from "../i18n/uk.ts";
import { dayDate, previousDayKey } from "../state/conversation-days.ts";

/** "Сьогодні", "Учора", else "21 грудня", with the year when it is not `today`'s. */
export function dayLabel(day: string, today: string): string {
  if (day === today) return t("conversation.day.today");
  if (day === previousDayKey(today)) return t("conversation.day.yesterday");
  return day.slice(0, 4) === today.slice(0, 4)
    ? formatDayLong(dayDate(day))
    : formatDayLongYear(dayDate(day));
}

export function DayDivider({ day, today }: { day: string; today: string }) {
  return (
    <li className="day-divider" data-kind="day">
      <time dateTime={day}>{dayLabel(day, today)}</time>
    </li>
  );
}
