import type { CalendarMonth } from "@mon22r/domain";

import { addDays, dayOf, daysBetween, mondayOf, monthDays } from "../days.js";
import type { Period } from "../intents.js";
import { comingMonth, dayAt, latestDay, lengthOf, monthOf, partsOf, type SaidDay, shift, spanOf } from "./dates.js";
import { readCount } from "./numbers.js";
import type { Token } from "./tokens.js";
import { PREPOSITIONS, table } from "./words.js";

type Found = { readonly period: Period; readonly start: number; readonly end: number };

/** The stretch of time a question or a report is about: `за октябрь`, `на прошлой неделе`, `с 1 по 15 ноября`. */
export function findPeriod(tokens: readonly Token[], today: string): Found | null {
  for (let index = 0; index < tokens.length; index += 1) {
    const found = periodAt(tokens, index, today);
    if (found === null) continue;
    // `на прошлых выходных`: the adjective belongs to the stretch.
    const led = /^(?:за|в|во|на|с|со)$/.test(tokens[index - 1]?.key ?? "");
    return { ...found, start: led ? index - 1 : index };
  }
  return null;
}

function periodAt(tokens: readonly Token[], start: number, today: string): Found | null {
  // `за весь октябрь`, `за всю неделю`.
  const whole = /^(?:весь|вс[юе]|цел(?:ый|ую))$/.test(tokens[start]?.key ?? "") ? 1 : 0;
  const found =
    rangeAt(tokens, start, today) ??
    singleDay(tokens, start, today) ??
    spanAt(tokens, start, today) ??
    (whole === 1 ? spanAt(tokens, start + 1, today) : null) ??
    monthsAt(tokens, start + whole, today) ??
    seasonAt(tokens, start + whole, today) ??
    yearAt(tokens, start, today);
  return found === null ? null : { ...found, start };
}

type Read = { readonly period: Period; readonly end: number };

function range(from: string, to: string): Period {
  return from <= to ? { unit: "range", from, to } : { unit: "range", from: to, to: from };
}

function rangeAt(tokens: readonly Token[], start: number, today: string): Read | null {
  // `с начала года`.
  const begins = /^со?$/.test(tokens[start]?.key ?? "") && /^начал[ао]$/.test(tokens[start + 1]?.key ?? "");
  const span = begins ? spanOf(tokens[start + 2]?.key) : null;
  if (span !== null) return { period: calendarSpan(span, 0, today), end: start + 3 };
  return closedRange(tokens, start, today) ?? openRange(tokens, start, today);
}

/** `с 1 по 15 ноября`, `1-10 ноября`, `с 28 октября по 3 ноября`, `вчера и сегодня`. */
function closedRange(tokens: readonly Token[], start: number, today: string): Read | null {
  const at = /^(?:со?|от|между)$/.test(tokens[start]?.key ?? "") ? start + 1 : start;
  // `1-10` is one token.
  const glued = /^(\d{1,2})-(\d{1,2})$/.exec(tokens[at]?.key ?? "");
  if (glued !== null) {
    const last = dayAt([numberToken(glued[2]), ...tokens.slice(at + 1)], 0, today);
    const from = last === null ? null : bareStart(glued[1], last.said);
    const period = from === null || last === null ? null : between(from, last.said, today);
    return period === null || last === null ? null : { period, end: at + last.end };
  }
  const first = dayAt(tokens, at, today);
  const joint = first?.end ?? at + 1;
  const join = tokens[joint]?.key ?? "";
  if (!/^(?:по|до|-|и)$/.test(join)) return null;
  const last = dayAt(tokens, joint + 1, today) ?? bareEnd(tokens, at, joint);
  const from = last === null ? null : first === null ? bareStart(tokens[at]?.key, last.said) : sameMonth(first, last);
  const period = last === null || from === null ? null : between(from, last.said, today);
  if (last === null || period === null) return null;
  // `в понедельник и среду` leaves a day out, so it is not a stretch.
  const apart = join === "и" && tokens[start]?.key !== "между" && daysBetween(period.from, period.to) !== 1;
  return apart ? null : { period, end: last.end };
}

/** `с октября`, `с прошлой недели`, `с понедельника`: until today. `до 10 ноября`: from the first of its month. */
function openRange(tokens: readonly Token[], start: number, today: string): Read | null {
  const lead = tokens[start]?.key ?? "";
  if (!/^(?:со?|до|после)$/.test(lead)) return null;
  if (tokens[start + 1]?.key === "утра") return { period: calendarSpan("day", 0, today), end: start + 2 };
  const at = /^начал[ао]$/.test(tokens[start + 1]?.key ?? "") ? start + 2 : start + 1;
  // A weekday is read after `в`, in the form it has there.
  const plain = tokens.map((token, index) => {
    const key = index === at - 1 ? "в" : WEEKDAY_FORMS[token.key];
    return key === undefined ? token : { ...token, key };
  });
  const found =
    singleDay(plain, at - 1, today) ??
    singleDay(plain, at, today) ??
    spanAt(plain, at, today) ??
    monthAt(plain, at, today) ??
    seasonAt(plain, at, today) ??
    yearAt(plain, at, today);
  if (found === null || /^(?:по|до|-)$/.test(tokens[found.end]?.key ?? "")) return null;
  const { unit, from, to } = found.period;
  if (lead === "после") return { period: range(addDays(to, 1), today), end: found.end };
  if (lead !== "до") return { period: range(from, today), end: found.end };
  if (unit === "day") return { period: range(`${from.slice(0, 8)}01`, from), end: found.end };
  return unit === "month" ? { period: range(`${from.slice(0, 5)}01-01`, addDays(from, -1)), end: found.end } : null;
}

const WEEKDAY_FORMS = table<string>({
  понедельника: "понедельник",
  вторника: "вторник",
  среды: "среду",
  четверга: "четверг",
  пятницы: "пятницу",
  субботы: "субботу",
  воскресенья: "воскресенье",
});

function numberToken(digits: string | undefined): Token {
  return { text: digits ?? "", key: digits ?? "", kind: "number", index: 0, spaced: true };
}

/** `с 1 по 15 ноября`: the first number takes the month and the year of the second. */
function bareStart(digits: string | undefined, last: SaidDay): SaidDay | null {
  const day = /^\d{1,2}$/.test(digits ?? "") ? Number(digits) : 0;
  if (day < 1 || last.type === "weekday") return null;
  return last.type === "calendar" ? { ...last, day } : { type: "exact", day: `${last.day.slice(0, 8)}${pad(day)}` };
}

/** `с 1 по 10`: two bare numbers are days when `с` and `по` say so. */
function bareEnd(tokens: readonly Token[], at: number, joint: number) {
  const led = /^со?$/.test(tokens[at - 1]?.key ?? "") && tokens[joint]?.key === "по";
  const digits = tokens[joint + 1]?.key ?? "";
  if (!led || !/^(?:[1-9]|[12]\d|3[01])$/.test(digits)) return null;
  return { said: { type: "calendar", day: Number(digits) } as const, end: joint + 2 };
}

/** `с 5-го по 10-е октября`: the month said once belongs to both days. */
function sameMonth({ said }: { readonly said: SaidDay }, last: { readonly said: SaidDay }): SaidDay {
  const bare = said.type === "calendar" && said.month === undefined;
  return bare && last.said.type === "calendar" ? { ...last.said, day: said.day } : said;
}

/** The latest such stretch that has begun, so `с 1 по 15 ноября` said on the 12th is this month. */
function between(first: SaidDay, last: SaidDay, today: string): Period | null {
  const from = latestDay(first, today);
  if ("problem" in from) return null;
  const to = last.type === "calendar" ? comingAfter(last, from.day) : latestDay(last, today);
  return to === null || "problem" in to ? null : range(from.day, to.day);
}

function comingAfter(said: SaidDay & { readonly type: "calendar" }, from: string): { readonly day: string } | null {
  const found = comingMonth(said, from);
  if (found === null || found.day > lengthOf(found)) return null;
  return { day: dayOf(found.year, found.month, found.day) };
}

function pad(day: number): string {
  return String(day).padStart(2, "0");
}

/** `неделя`, `прошлый месяц`, `этот год`, `последние 7 дней`, `всё время`, `полгода`, `выходные`. */
function spanAt(tokens: readonly Token[], start: number, today: string): Read | null {
  const word = tokens[start]?.key ?? "";
  if (word === "все" && /^врем/.test(tokens[start + 1]?.key ?? "")) {
    return { period: range("2000-01-01", today), end: start + 2 };
  }
  const lastOnes = /^(?:прошл|минувш|последн)/.test(word) ? 1 : 0;
  if (/^выходны[ех]$/.test(tokens[start + lastOnes]?.key ?? "")) {
    const monday = mondayOf(today);
    const saturday = addDays(monday, addDays(monday, 5) > today || lastOnes === 1 ? -2 : 5);
    return { period: range(saturday, addDays(saturday, 1)), end: start + lastOnes + 1 };
  }
  const recent = /^последн/.test(word);
  const steps = STEPS.find(([pattern]) => pattern.test(word))?.[1];
  const lead = recent || steps !== undefined ? 1 : 0;
  const count = steps === undefined || steps === 0 ? readCount(tokens, start + lead) : null;
  const at = count?.end ?? start + lead;
  const key = tokens[at]?.key ?? "";
  if (key === "полгода") return { period: range(addDays(shift(today, -6, "month"), 1), today), end: at + 1 };
  if (/^квартал(?:а|е)?$/.test(key)) return { period: quarter(steps ?? 0, today), end: at + 1 };
  const span = spanOf(key) ?? CASES.find(([pattern]) => pattern.test(key))?.[1] ?? null;
  if (span === null) return null;
  if (count !== null || recent) {
    const from = addDays(shift(today, -(count?.count ?? 1), span), 1);
    return { period: range(from, today), end: at + 1 };
  }
  return { period: calendarSpan(span, steps ?? 0, today), end: at + 1 };
}

/** How far from now `прошлый`, `этот` and `следующий` are. */
const STEPS: readonly (readonly [RegExp, number])[] = [
  [/^позапрошл/, -2],
  [/^(?:прошл|минувш|предыдущ)/, -1],
  [/^(?:эт(?:от|а|у|ой|ом|ого)|текущ)/, 0],
  [/^(?:следующ|будущ)/, 1],
];

/** Forms that only follow a preposition: `на неделе`, `в месяце`, `в году`. */
const CASES = [
  [/^недел(?:е|ей)$/, "week"],
  [/^месяц(?:е|ем)$/, "month"],
  [/^году$/, "year"],
  [/^сутки$/, "day"],
] as const;

function calendarSpan(span: "day" | "week" | "month" | "year", steps: number, today: string): Period {
  const day = shift(today, steps, span);
  const { year, month } = partsOf(day);
  if (span === "day") return { unit: "day", from: day, to: day };
  if (span === "week") return { unit: "week", from: mondayOf(day), to: addDays(mondayOf(day), 6) };
  if (span === "month") return wholeMonth({ year, month });
  return wholeYear(year);
}

function quarter(steps: number, today: string): Period {
  const { year, month } = partsOf(today);
  const first = shift(dayOf(year, month - ((month - 1) % 3), 1), steps * 3, "month");
  return range(first, addDays(shift(first, 3, "month"), -1));
}

export function wholeMonth(month: CalendarMonth): Period {
  return { unit: "month", ...monthDays(month) };
}

function wholeYear(year: number): Period {
  return { unit: "year", from: dayOf(year, 1, 1), to: dayOf(year, 12, 31) };
}

/** `в январе и феврале`, `с января по март`: from the first day of one month to the last day of another. */
function monthsAt(tokens: readonly Token[], start: number, today: string): Read | null {
  const first = monthAt(tokens, start, today);
  if (first === null || !/^(?:и|по|до|-)$/.test(tokens[first.end]?.key ?? "")) return first;
  const lead = /^во?$/.test(tokens[first.end + 1]?.key ?? "") ? 1 : 0;
  const last = monthAt(tokens, first.end + 1 + lead, today);
  if (last === null) return first;
  // `с ноября по январь`, said in February, began the year before.
  const from = first.period.from > last.period.from ? shift(first.period.from, -1, "year") : first.period.from;
  return { period: range(from, last.period.to), end: last.end };
}

const SEASONS: readonly (readonly [RegExp, number])[] = [
  [/^(?:весн[ауы]|весной)$/, 3],
  [/^(?:лето|лета|летом)$/, 6],
  [/^(?:осень|осени|осенью)$/, 9],
  [/^(?:зим[ауы]|зимой)$/, 12],
];

/** `за лето`, `зимой`: the latest such season that has begun. */
function seasonAt(tokens: readonly Token[], start: number, today: string): Read | null {
  const past = /^(?:прошл|эт)/.test(tokens[start]?.key ?? "") ? 1 : 0;
  const begins = SEASONS.find(([pattern]) => pattern.test(tokens[start + past]?.key ?? ""))?.[1];
  if (begins === undefined) return null;
  const { year } = partsOf(today);
  const thisYear = dayOf(year, begins, 1);
  const from = thisYear > today ? shift(thisYear, -1, "year") : thisYear;
  const last = partsOf(shift(from, 2, "month"));
  return { period: range(from, dayOf(last.year, last.month, lengthOf(last))), end: start + past + 1 };
}

/** `октябрь`, `октября 2025`, `октябре прошлого года`: without a year the latest such month that has begun. */
function monthAt(tokens: readonly Token[], start: number, today: string): Read | null {
  // `в прошлом октябре`.
  const lead = /^(?:прошл|эт(?:от|ом|ого)$)/.test(tokens[start]?.key ?? "") ? 1 : 0;
  const month = monthOf(tokens[start + lead]?.key);
  if (month === null) return null;
  const at = start + lead + 1;
  const now = partsOf(today);
  const next = tokens[at]?.key ?? "";
  const steps = /^года?$/.test(tokens[at + 1]?.key ?? "")
    ? STEPS.find(([pattern]) => pattern.test(next))?.[1]
    : undefined;
  if (steps !== undefined) return { period: wholeMonth({ year: now.year + steps, month }), end: at + 2 };
  const written = /^20\d{2}$/.test(next) ? Number(next) : null;
  const year = written ?? (month > now.month ? now.year - 1 : now.year);
  const named = written !== null && /^(?:года|год|г)$/.test(tokens[at + 1]?.key ?? "");
  return { period: wholeMonth({ year, month }), end: at + (written === null ? 0 : named ? 2 : 1) };
}

/** `2025 год`, `за 2025`, and `итоги 2025`, `расходы 2025`, where a year of late is hardly an amount. */
function yearAt(tokens: readonly Token[], start: number, today: string): Read | null {
  const key = tokens[start]?.key ?? "";
  if (!/^20\d{2}$/.test(key)) return null;
  const named = /^(?:год|году|года|г)$/.test(tokens[start + 1]?.key ?? "");
  const previous = tokens[start - 1]?.key ?? "";
  const age = partsOf(today).year - Number(key);
  const summed = TOTAL_OF.test(previous) && start === tokens.length - 1 && age >= 0 && age <= 5;
  if (!named && !summed && !PREPOSITIONS.has(previous)) return null;
  return { period: wholeYear(Number(key)), end: start + (named ? 2 : 1) };
}

const TOTAL_OF = /^(?:итоги?|отчет|сводка|статистика|траты|расходы|доходы)$/;

function singleDay(tokens: readonly Token[], start: number, today: string): Read | null {
  const found = dayAt(tokens, start, today);
  if (found === null) return null;
  const settled = latestDay(found.said, today);
  return "problem" in settled ? null : { period: { unit: "day", from: settled.day, to: settled.day }, end: found.end };
}
