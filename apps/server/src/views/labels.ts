import type { CalendarMonth } from "@mon22r/domain";

import { dayLabel, inMonthLabel, monthName, screens } from "../copy.js";
import { addDays, daysBetween, mondayOf } from "../days.js";
import type { Period } from "../intents.js";

/** How days and periods are written. The year is named only when it is not the year of `today`. */

export function capitalize(value: string): string {
  return `${value.charAt(0).toUpperCase()}${value.slice(1)}`;
}

/** `10 ноября` or `10 ноября 2025`. */
export function dateLabel(day: string, today: string): string {
  return `${dayLabel(day)}${yearSuffix(Number(day.slice(0, 4)), today)}`;
}

/** `Сегодня, 12 ноября`, `Вчера, 11 ноября` or `10 ноября`. */
export function dayTitle(day: string, today: string): string {
  const near = nearDay(day, today);
  const date = dateLabel(day, today);
  return near === null ? date : `${capitalize(near)}, ${date}`;
}

/** `9–15 ноября` or `26 октября – 1 ноября`. */
export function rangeLabel(from: string, to: string, today: string): string {
  if (from === to) return dateLabel(to, today);
  if (from.slice(0, 7) === to.slice(0, 7)) return `${Number(from.slice(8))}–${dateLabel(to, today)}`;
  return `${dateLabel(from, today)} – ${dateLabel(to, today)}`;
}

/** `Эта неделя` or `Прошлая неделя`, for the Monday it starts on. Null for any other week. */
export function nearWeek(monday: string, today: string): string | null {
  const ago = daysBetween(monday, mondayOf(today));
  return ago === 0 ? screens.thisWeek : ago === 7 ? screens.lastWeek : null;
}

/** `октябрь` or `октябрь 2025`. */
export function monthTitle(month: CalendarMonth, today: string): string {
  return `${monthName(month.month)}${yearSuffix(month.year, today)}`;
}

/** `в октябре` or `в октябре 2025`. */
export function inMonth(month: CalendarMonth, today: string): string {
  return `${inMonthLabel(month.month)}${yearSuffix(month.year, today)}`;
}

/** The period inside a sentence: `вчера`, `на этой неделе`, `в октябре`, `за 1–12 ноября`. */
export function whenLabel(period: Period, today: string): string {
  switch (period.unit) {
    case "day":
      return nearDay(period.from, today) ?? dateLabel(period.from, today);
    case "week":
      if (period.from === mondayOf(today)) return screens.onThisWeek;
      if (period.from === addDays(mondayOf(today), -7)) return screens.onLastWeek;
      return screens.during(rangeLabel(period.from, period.to, today));
    case "month":
      return inMonth({ year: Number(period.from.slice(0, 4)), month: Number(period.from.slice(5, 7)) }, today);
    case "year":
      return screens.inYear(Number(period.from.slice(0, 4)));
    case "range":
      return screens.during(rangeLabel(period.from, period.to, today));
  }
}

function nearDay(day: string, today: string): string | null {
  const ago = daysBetween(day, today);
  return ago === 0 ? screens.today : ago === 1 ? screens.yesterday : null;
}

function yearSuffix(year: number, today: string): string {
  return year === Number(today.slice(0, 4)) ? "" : ` ${year}`;
}
