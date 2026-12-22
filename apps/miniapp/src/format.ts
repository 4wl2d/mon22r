/** Between groups of digits and before a currency code: the number never breaks across lines. */
const GROUP = "\u00A0";
/** The server takes at most 10^13 minor units, so a field stops at 13 digits with the decimals counted in. */
const MAX_DIGITS = 13;

const ZERO_DECIMAL = new Set(["CLP", "ISK", "JPY", "KRW", "UGX", "VND", "XAF", "XOF"]);
const THREE_DECIMAL = new Set(["BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"]);

const NOMINATIVE = [
  "январь",
  "февраль",
  "март",
  "апрель",
  "май",
  "июнь",
  "июль",
  "август",
  "сентябрь",
  "октябрь",
  "ноябрь",
  "декабрь",
] as const;

const GENITIVE = [
  "января",
  "февраля",
  "марта",
  "апреля",
  "мая",
  "июня",
  "июля",
  "августа",
  "сентября",
  "октября",
  "ноября",
  "декабря",
] as const;

const PREPOSITIONAL = [
  "январе",
  "феврале",
  "марте",
  "апреле",
  "мае",
  "июне",
  "июле",
  "августе",
  "сентябре",
  "октябре",
  "ноябре",
  "декабре",
] as const;

const WEEKDAYS = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"] as const;

export type MonthPoint = {
  readonly year: number;
  readonly month: number;
};

/** Display exponent. Matches the ledger table and does not change stored minor units. */
export function minorExponent(currency: string): number {
  if (ZERO_DECIMAL.has(currency)) return 0;
  if (THREE_DECIMAL.has(currency)) return 3;
  return 2;
}

export function monthKey(point: MonthPoint): string {
  return `${String(point.year).padStart(4, "0")}-${String(point.month).padStart(2, "0")}`;
}

export function sameMonth(left: MonthPoint, right: MonthPoint): boolean {
  return left.year === right.year && left.month === right.month;
}

/** Negative when `left` is the earlier month. */
export function compareMonths(left: MonthPoint, right: MonthPoint): number {
  return left.year * 12 + left.month - (right.year * 12 + right.month);
}

export function addMonths(point: MonthPoint, delta: number): MonthPoint {
  const index = point.year * 12 + (point.month - 1) + delta;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

export function daysInMonth(point: MonthPoint): number {
  return new Date(Date.UTC(point.year, point.month, 0)).getUTCDate();
}

/** `2026-11`, 5 -> `2026-11-05`. */
export function dayOfMonth(point: MonthPoint, day: number): string {
  return `${monthKey(point)}-${String(day).padStart(2, "0")}`;
}

export function monthOfDay(day: string): MonthPoint {
  return { year: Number(day.slice(0, 4)), month: Number(day.slice(5, 7)) };
}

/** The calendar day it is now in the ledger's time zone. */
export function todayIn(timeZone: string, now = new Date()): string {
  return dayKey(now.toISOString(), timeZone);
}

/** Moves a calendar day `YYYY-MM-DD` by whole days. */
export function addDays(day: string, delta: number): string {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}

/** How many cells stay empty before the 1st in a week that starts on Monday. */
export function leadingBlanks(point: MonthPoint): number {
  return (new Date(`${dayOfMonth(point, 1)}T00:00:00.000Z`).getUTCDay() + 6) % 7;
}

function isTimeZone(value: string): boolean {
  if (value.length === 0 || value.trim() !== value) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value }).format(0);
    return true;
  } catch {
    return false;
  }
}

export function formatMonthTitle(point: MonthPoint): string {
  const name = NOMINATIVE[point.month - 1];
  if (!name) return String(point.year);
  const first = name[0];
  if (!first) return String(point.year);
  return `${first.toUpperCase()}${name.slice(1)} ${point.year}`;
}

/** `ноябре`, for sentences such as «в ноябре». */
function monthPrepositional(month: number): string {
  return PREPOSITIONAL[month - 1] ?? "";
}

/** `2026-11-10` -> `10 ноября`. */
export function formatDay(day: string): string {
  const match = /^\d{4}-(\d{2})-(\d{2})/.exec(day);
  const name = GENITIVE[Number(match?.[1]) - 1];
  return name === undefined ? day : `${Number(match?.[2])} ${name}`;
}

/** The same with the year when it is another one than today's. */
export function formatDayOf(day: string, today: string): string {
  return day.slice(0, 4) === today.slice(0, 4) ? formatDay(day) : `${formatDay(day)} ${day.slice(0, 4)}`;
}

/** The day in two parts: what to notice first, and the rest. `Сегодня` + `12 ноября`, or `10 ноября` + `вт`. */
export function dayHeading(day: string, today: string): { readonly name: string; readonly detail: string } {
  if (day === today) return { name: "Сегодня", detail: formatDay(day) };
  if (day === addDays(today, -1)) return { name: "Вчера", detail: formatDay(day) };
  const weekday = WEEKDAYS[new Date(`${day}T00:00:00.000Z`).getUTCDay()] ?? "";
  const year = day.slice(0, 4);
  return { name: formatDay(day), detail: year === today.slice(0, 4) ? weekday : `${year}, ${weekday}` };
}

/** `10 ноября, 12:14`. */
export function formatDateTime(iso: string, timeZone: string): string {
  const clock = formatClock(iso, timeZone);
  const day = formatDay(dayKey(iso, timeZone));
  return clock === "" ? day : `${day}, ${clock}`;
}

/** `1290` -> `21:30`: a minute of the day as a clock. */
export function formatMinute(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}

/** Russian plural: `plural(3, "запись", "записи", "записей")` -> `записи`. */
export function plural(count: number, one: string, few: string, many: string): string {
  const tens = Math.abs(count) % 100;
  const units = tens % 10;
  if (tens > 10 && tens < 20) return many;
  if (units === 1) return one;
  if (units >= 2 && units <= 4) return few;
  return many;
}

/** `counted(3, "запись", "записи", "записей")` -> `3 записи`. */
export function counted(count: number, one: string, few: string, many: string): string {
  return `${groupDigits(String(count))}${GROUP}${plural(count, one, few, many)}`;
}

/** Share of a total as a whole percent, `<1` for a sliver, empty when there is no total to compare with. */
export function formatShare(part: number, total: number): string {
  if (total <= 0 || part <= 0) return "";
  const percent = (part / total) * 100;
  if (percent < 1) return "<1%";
  return `${Math.round(percent)}%`;
}

/** The same share as the length of a bar, in percent. A sliver stays visible. */
export function shareWidth(part: number, total: number): number {
  if (total <= 0 || part <= 0) return 0;
  return Math.min(100, Math.max(1.5, (part / total) * 100));
}

/**
 * What was spent next to the month before, in words: `На 12% меньше, чем в ноябре к этому дню`.
 * `partial` says that the month before is counted up to the same day. Empty when there is nothing to compare.
 */
export function compareSpending(input: {
  readonly nowMinor: number;
  readonly beforeMinor: number;
  readonly beforeMonth: number;
  readonly partial: boolean;
}): string {
  const { nowMinor, beforeMinor } = input;
  const when = `в ${monthPrepositional(input.beforeMonth)}${input.partial ? " к этому дню" : ""}`;
  if (nowMinor <= 0) return "";
  if (beforeMinor <= 0) return `${when[0]?.toUpperCase()}${when.slice(1)} расходов не было`;
  if (nowMinor === beforeMinor) return `Столько же, сколько ${when}`;
  if (nowMinor >= beforeMinor * 2) {
    const times =
      nowMinor >= beforeMinor * 10 ? Math.round(nowMinor / beforeMinor) : roundTenth(nowMinor / beforeMinor);
    const word = Number.isInteger(times) ? plural(times, "раз", "раза", "раз") : "раза";
    return `В ${String(times).replace(".", ",")} ${word} больше, чем ${when}`;
  }
  const percent = Math.round((Math.abs(nowMinor - beforeMinor) / beforeMinor) * 100);
  if (percent === 0) return `Почти столько же, сколько ${when}`;
  return `На ${percent}% ${nowMinor < beforeMinor ? "меньше" : "больше"}, чем ${when}`;
}

function roundTenth(value: number): number {
  return Math.round(value * 10) / 10;
}

const COMMON_CURRENCIES = ["EUR", "RSD", "RUB", "GBP", "USD"] as const;

/** ISO 4217 codes the device knows, for a picker. The ledger's server has the final say on a code. */
export function listCurrencies(): readonly string[] {
  try {
    const codes = Intl.supportedValuesOf("currency");
    if (codes.length > 0) return codes;
  } catch {
    // An older web view: the common ones are enough to get started.
  }
  return COMMON_CURRENCIES;
}

/** `сербский динар` for `RSD`, or an empty string when the device has no name for the code. */
export function currencyName(code: string): string {
  try {
    const name = new Intl.DisplayNames(["ru"], { type: "currency" }).of(code);
    return name === undefined || name === code ? "" : name;
  } catch {
    return "";
  }
}

export function deviceTimeZone(): string | null {
  try {
    const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    return isTimeZone(zone) ? zone : null;
  } catch {
    return null;
  }
}

/** IANA time zones the device knows, for a picker. */
export function listTimeZones(): readonly string[] {
  try {
    return Intl.supportedValuesOf("timeZone");
  } catch {
    return [];
  }
}

/** Offset of a zone from UTC right now, as `UTC+1` or `UTC+5:30`. */
export function formatUtcOffset(timeZone: string, now = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "shortOffset" }).formatToParts(now);
    const offset = parts.find((part) => part.type === "timeZoneName")?.value ?? "";
    return offset.replace("GMT", "UTC");
  } catch {
    return "";
  }
}

function formatClock(iso: string, timeZone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("ru-RU", {
    timeZone: safeZone(timeZone),
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

export function dayKey(iso: string, timeZone: string): string {
  const parts = zonedParts(new Date(iso), timeZone);
  if (!parts) return iso;
  return `${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

/** `1 200,50 RSD` or `350 RSD`: grouped, with a decimal comma, and without an empty fraction. */
export function formatMinor(amountMinor: number, currency: string): string {
  return `${formatAmount(amountMinor, currency)}${GROUP}${currency}`;
}

/** The number without the currency code, for places where the code is shown once nearby. */
export function formatAmount(amountMinor: number, currency: string): string {
  return `${amountMinor < 0 ? "−" : ""}${formatMajor(Math.abs(amountMinor), currency)}`;
}

/** The number with the sign of a result: `+` above zero, `−` below, none at zero. No currency code. */
export function formatSignedAmount(amountMinor: number, currency: string): string {
  return `${amountMinor > 0 ? "+" : ""}${formatAmount(amountMinor, currency)}`;
}

/** A signed amount for a list of movements: `+` for money in, `−` for money out. */
export function formatSigned(amountMinor: number, currency: string, direction: "inflow" | "outflow"): string {
  return `${direction === "inflow" ? "+" : "−"}${formatMajor(Math.abs(amountMinor), currency)}${GROUP}${currency}`;
}

/** An average or another figure that is not exact to the last unit: whole major units only. */
export function formatRounded(amountMinor: number, currency: string): string {
  const scale = 10 ** minorExponent(currency);
  return formatMinor(Math.round(amountMinor / scale) * scale, currency);
}

/**
 * What an amount field shows after a keystroke, and where the caret goes: digits in groups, one decimal comma
 * for a comma or a dot, no more decimals than the currency has. Characters that do not fit are dropped.
 */
export function typeAmount(
  raw: string,
  caret: number,
  currency: string,
  signed = false,
): { readonly text: string; readonly caret: number } {
  const exponent = minorExponent(currency);
  let major = "";
  let fraction: string | null = null;
  let kept = 0;
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw.charAt(index);
    if (/\d/.test(char)) {
      if (fraction === null && major.length < MAX_DIGITS - exponent) major += char;
      else if (fraction !== null && fraction.length < exponent) fraction += char;
      else continue;
    } else if ((char === "," || char === ".") && fraction === null && exponent > 0) fraction = "";
    else continue;
    // The caret stays after the same digits, wherever the group spaces move.
    if (index < caret) kept += 1;
  }
  const zeros = /^0+(?=\d)/.exec(major)?.[0].length ?? 0;
  major = major.slice(zeros);
  kept = Math.max(0, kept - zeros);
  if (major === "" && fraction !== null) {
    major = "0";
    kept += 1;
  }
  const sign = signed && /^\s*[-−]/.test(raw) ? "−" : "";
  const text = `${sign}${groupDigits(major)}${fraction === null ? "" : `,${fraction}`}`;
  return { text, caret: caretAfter(text, kept, sign.length) };
}

/** Position in `text` right after its first `kept` digits and comma. */
function caretAfter(text: string, kept: number, start: number): number {
  let position = start;
  for (let seen = 0; seen < kept && position < text.length; position += 1) {
    if (text[position] !== GROUP) seen += 1;
  }
  return position;
}

/**
 * Reads what an amount field shows into minor units, digit by digit and never through a fraction.
 * Null when it is empty or has more decimals than the currency.
 */
export function readAmount(text: string, currency: string): number | null {
  const match = /^([-−]?)(\d+)(?:,(\d*))?$/.exec(text.replace(/\s/g, ""));
  if (!match) return null;
  const fraction = match[3] ?? "";
  const exponent = minorExponent(currency);
  if (fraction.length > exponent) return null;
  const minor = Number(`${match[2]}${fraction.padEnd(exponent, "0")}`);
  if (!Number.isSafeInteger(minor)) return null;
  return match[1] === "" || minor === 0 ? minor : -minor;
}

/** What is wrong with a typed amount that has to be above zero. Empty when it is fine. */
export function amountProblem(text: string, currency: string): string {
  if (text.trim() === "") return "Укажите сумму.";
  const minor = readAmount(text, currency);
  if (minor === null) {
    const digits = minorExponent(currency);
    return digits === 0
      ? `В ${currency} сумма без дробной части.`
      : `В ${currency} не больше ${digits} знаков после запятой.`;
  }
  return minor > 0 ? "" : "Сумма должна быть больше нуля.";
}

/** An amount pasted from elsewhere, such as `1.234,56 €` or `1,234.56`, the way the field shows it. */
export function pasteAmount(text: string, currency: string): string | null {
  const number = /\d[\d\s.,]*/.exec(text)?.[0].replace(/[\s.,]+$/, "");
  const minor = number === undefined ? null : parseMinorInput(number, currency);
  return minor === null ? null : formatAmount(minor, currency);
}

/**
 * Reads an amount written elsewhere into minor units, guessing which separator groups and which is decimal.
 * Returns null when the text is empty or has more fraction digits than the currency allows.
 */
export function parseMinorInput(input: string, currency: string): number | null {
  let compact = input.replace(/\s/g, " ").trim();
  if (compact.length === 0) return null;
  if (compact.startsWith("+")) compact = compact.slice(1).trim();
  if (compact.startsWith("−") || compact.startsWith("-")) return null;
  compact = compact.replace(/ /g, "");
  if (!/^\d[\d.,]*$/.test(compact)) return null;
  const parts = splitMajorFraction(compact);
  if (!parts) return null;
  const exponent = minorExponent(currency);
  if (parts.fraction.length > exponent) return null;
  const digits = `${parts.major}${parts.fraction.padEnd(exponent, "0")}`.replace(/^0+(?=\d)/, "");
  const minor = Number(digits);
  if (!Number.isSafeInteger(minor)) return null;
  return minor;
}

function formatMajor(absoluteMinor: number, currency: string): string {
  const exponent = minorExponent(currency);
  const scale = 10 ** exponent;
  const major = groupDigits(String(Math.floor(absoluteMinor / scale)));
  const fraction = absoluteMinor % scale;
  return fraction === 0 ? major : `${major},${String(fraction).padStart(exponent, "0")}`;
}

function groupDigits(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, GROUP);
}

function splitMajorFraction(compact: string): { major: string; fraction: string } | null {
  const comma = compact.lastIndexOf(",");
  const dot = compact.lastIndexOf(".");
  if (comma !== -1 && dot !== -1) {
    const decimalIndex = Math.max(comma, dot);
    const decimalChar = compact[decimalIndex];
    if (decimalChar !== "," && decimalChar !== ".") return null;
    const grouping = decimalChar === "," ? "." : ",";
    const major = compact.slice(0, decimalIndex).replaceAll(grouping, "");
    const fraction = compact.slice(decimalIndex + 1);
    if (!digitsOnly(major) || !digitsOnly(fraction)) return null;
    if (major.includes(grouping) || fraction.includes(",") || fraction.includes(".")) return null;
    return { major, fraction };
  }
  if (/^\d{1,3}([.,])\d{3}(?:\1\d{3})*$/.test(compact)) {
    return { major: compact.replaceAll(/[.,]/g, ""), fraction: "" };
  }
  if (comma !== -1 || dot !== -1) {
    const decimalIndex = Math.max(comma, dot);
    const major = compact.slice(0, decimalIndex);
    const fraction = compact.slice(decimalIndex + 1);
    if (major.includes(",") || major.includes(".") || fraction.includes(",") || fraction.includes(".")) return null;
    if (!digitsOnly(major) || !digitsOnly(fraction)) return null;
    return { major, fraction };
  }
  if (!digitsOnly(compact)) return null;
  return { major: compact, fraction: "" };
}

function digitsOnly(value: string): boolean {
  return /^\d+$/.test(value);
}

function safeZone(timeZone: string): string {
  return isTimeZone(timeZone) ? timeZone : "UTC";
}

function zonedParts(instant: Date, timeZone: string): { year: number; month: number; day: number } | null {
  if (Number.isNaN(instant.getTime())) return null;
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-US", {
      timeZone: safeZone(timeZone),
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(instant);
  } catch {
    return null;
  }
  const year = numberPart(parts, "year");
  const month = numberPart(parts, "month");
  const day = numberPart(parts, "day");
  if (year === null || month === null || day === null) return null;
  return { year, month, day };
}

function numberPart(parts: readonly Intl.DateTimeFormatPart[], type: string): number | null {
  const raw = parts.find((part) => part.type === type)?.value;
  if (raw === undefined || !/^\d+$/.test(raw)) return null;
  return Number(raw);
}
