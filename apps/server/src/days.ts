import { type CalendarMonth, LedgerError, zonedDateTimeToUtc } from "@mon22r/domain";

/** Calendar days are `YYYY-MM-DD` strings in the ledger's time zone. They compare and sort as text. */

const DAY_MS = 86_400_000;

export type LocalClock = {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
};

const formatters = new Map<string, Intl.DateTimeFormat>();

/** The wall clock of an instant in a time zone. */
export function localClock(instant: Date, timeZone: string): LocalClock {
  let formatter = formatters.get(timeZone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(timeZone, formatter);
  }
  const parts = new Map(formatter.formatToParts(instant).map((part) => [part.type, part.value]));
  const read = (type: Intl.DateTimeFormatPartTypes): number => {
    const raw = parts.get(type);
    if (raw === undefined || !/^\d+$/.test(raw)) {
      throw new LedgerError("invalid_time_zone", `Could not read ${type}`);
    }
    return Number(raw);
  };
  return {
    year: read("year"),
    month: read("month"),
    day: read("day"),
    hour: read("hour") % 24,
    minute: read("minute"),
    second: read("second"),
  };
}

export function localDay(instant: Date, timeZone: string): string {
  const clock = localClock(instant, timeZone);
  return dayOf(clock.year, clock.month, clock.day);
}

export function dayOf(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Reads `YYYY-MM-DD`. Null for anything else and for a day that does not exist. */
export function parseDay(
  value: string,
): { readonly year: number; readonly month: number; readonly day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (match === null) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (year < 1 || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return { year, month, day };
}

export function addDays(day: string, count: number): string {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + count * DAY_MS).toISOString().slice(0, 10);
}

/** Days from the first to the second; negative when the second is earlier. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / DAY_MS);
}

/** Monday of the week the day is in. */
export function mondayOf(day: string): string {
  const weekday = new Date(`${day}T00:00:00.000Z`).getUTCDay();
  return addDays(day, -((weekday + 6) % 7));
}

export function monthDays(month: CalendarMonth): { readonly from: string; readonly to: string } {
  const last = new Date(Date.UTC(month.year, month.month, 0)).getUTCDate();
  return { from: dayOf(month.year, month.month, 1), to: dayOf(month.year, month.month, last) };
}

/** The instant with the local time of day of `clock` on another local day. */
export function atDay(day: string, timeZone: string, clock: Date): Date {
  const date = parseDay(day);
  if (date === null) throw new LedgerError("invalid_posting", "Day must be YYYY-MM-DD");
  const { hour, minute, second } = localClock(clock, timeZone);
  return zonedDateTimeToUtc({ ...date, hour, minute, second, timeZone });
}

/** Local days `from`..`to`, both included, as the half-open range `listTransactions` takes. */
export function dayRange(
  from: string,
  to: string,
  timeZone: string,
): { readonly fromInclusive: string; readonly toExclusive: string } {
  const start = parseDay(from);
  const end = parseDay(addDays(to, 1));
  if (start === null || end === null) throw new LedgerError("invalid_posting", "Day must be YYYY-MM-DD");
  return {
    fromInclusive: zonedDateTimeToUtc({ ...start, timeZone }).toISOString(),
    toExclusive: zonedDateTimeToUtc({ ...end, timeZone }).toISOString(),
  };
}
