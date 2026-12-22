import type { CalendarMonth } from "@mon22r/domain";

import { addDays, dayOf, mondayOf, parseDay } from "../days.js";
import { isFew, scanAmounts, tellsHowMany } from "./amounts.js";
import { currencyWord, isCounted } from "./currencies.js";
import { parseNumeral } from "./decimals.js";
import { isAccountWord, looksLikeAdjective } from "./forms.js";
import { isExactThing, isKnownThing } from "./goods.js";
import { readCount, readNumber, readOrdinal } from "./numbers.js";
import { LONGEST_ENTRY, THOUSANDS, type Token, without } from "./tokens.js";
import { INCOME_NOUNS, PREPOSITIONS, table, wordSet } from "./words.js";

/** A day as it was said, before the calendar decides which one it is. */
export type SaidDay =
  | { readonly type: "exact"; readonly day: string }
  | { readonly type: "weekday"; readonly weekday: number; readonly which: "last" | "next" | "nearest" }
  | { readonly type: "calendar"; readonly day: number; readonly month?: number; readonly year?: number };

export type DayProblem = "future_date" | "no_such_day";
type Found = { readonly said: SaidDay; readonly start: number; readonly end: number };

const OFFSETS = table<number>({
  сегодня: 0,
  седня: 0,
  today: 0,
  вчера: -1,
  yesterday: -1,
  позавчера: -2,
  позапозавчера: -3,
  завтра: 1,
  послезавтра: 2,
});
/** `вчерашний обед`, `позавчерашнее такси`. */
const OFFSET_ADJECTIVES: readonly (readonly [RegExp, number])[] = [
  [/^сегодняшн/, 0],
  [/^вчерашн/, -1],
  [/^позавчерашн/, -2],
];
/** Monday first. The accusative and the nominative, then abbreviations and usual slips. */
const WEEKDAYS = [
  "понедельник пн пон",
  "вторник вт втор",
  "среду среда ср",
  "четверг чт четв",
  "пятницу пятница пт пятн",
  "субботу суббота сб суб суботу субота",
  "воскресенье вс воскр воскресение",
].map((line) => line.split(" "));
const MONTHS = [
  "январь января январе янв",
  "февраль февраля феврале фев февр",
  "март марта марте мар",
  "апрель апреля апреле апр",
  "май мая мае",
  "июнь июня июне июн",
  "июль июля июле июл",
  "август августа августе авг",
  "сентябрь сентября сентябре сен сент",
  "октябрь октября октябре окт",
  "ноябрь ноября ноябре ноя нояб",
  "декабрь декабря декабре дек",
].map((line) => new Set(line.split(" ")));
/** `билет 1-го класса` has no day in it. */
const NOT_A_DAY = /^(?:класс|сорт|этаж|уровн|подъезд|размер|канал|ряд|вагон|издани|мест|заняти)/;

/** Month number of a word in any case, or null. */
export function monthOf(key: string | undefined): number | null {
  const index = MONTHS.findIndex((forms) => forms.has(key ?? ""));
  return index === -1 ? null : index + 1;
}

export function isWeekday(key: string | undefined): boolean {
  return WEEKDAYS.some((forms) => forms.includes(key ?? ""));
}

/** A day said at `start`: `вчера`, `в пятницу`, `3 дня назад`, `5 ноября 2025`, `5-го числа`, `05.11`. */
export function dayAt(tokens: readonly Token[], start: number, today: string): Found | null {
  const token = tokens[start];
  if (token === undefined || token.fixed || token.kind === "mark") return null;
  const offset = OFFSETS[token.key] ?? OFFSET_ADJECTIVES.find(([pattern]) => pattern.test(token.key))?.[1];
  if (offset !== undefined) return exact(addDays(today, offset), start, start + 1);
  // `прошлой ночью такси 900`: it began yesterday.
  if (/^прошл(?:ой|ым)$/.test(token.key) && /^(?:ночью|вечером)$/.test(tokens[start + 1]?.key ?? "")) {
    return exact(addDays(today, -1), start, start + 2);
  }
  return (
    dayWithin(tokens, start, today) ??
    weekdayAt(tokens, start, today) ??
    agoAt(tokens, start, today) ??
    calendarAt(tokens, start, today) ??
    writtenDate(tokens, start)
  );
}

function exact(day: string, start: number, end: number): Found {
  return { said: { type: "exact", day }, start, end };
}

function weekdayAt(tokens: readonly Token[], start: number, today: string): Found | null {
  const lead = /^(?:во?|за)$/.test(tokens[start]?.key ?? "") ? 1 : 0;
  const modifier = tokens[start + lead]?.key ?? "";
  const earlier = /^позапрошл/.test(modifier);
  const which =
    earlier || /^(?:прошл|минувш|ту$|тот$|то$)/.test(modifier)
      ? "last"
      : /^следующ/.test(modifier)
        ? "next"
        : "nearest";
  const skipped = which !== "nearest" || /^эт(?:от|у|о)$/.test(modifier) ? 1 : 0;
  const place = start + lead + skipped;
  const weekday = WEEKDAYS.findIndex((forms) => forms.includes(tokens[place]?.key ?? ""));
  if (weekday === -1) return null;
  // Without `в` a weekday is a day only at the start of a line or after its amount: `пт: такси 500`, `такси 500 (пт)`.
  const opens = lead + skipped > 0 || start === 0 || tokens[start - 1]?.key === ":";
  const closes = isLast(tokens, place) && isAfterAmount(tokens, start);
  // `обед чт 900`, `обед среда 900`, but not `лампа 10 вт` or `чёрная пятница 900`.
  const previous = tokens[place - 1];
  const between =
    tokens[place + 1]?.kind === "number" && previous?.kind === "word" && !looksLikeAdjective(previous.key);
  if (!opens && !closes && !between) return null;
  if (earlier) return exact(addDays(mondayOf(today), weekday - 14), start, place + 1);
  return { said: { type: "weekday", weekday, which }, start, end: place + 1 };
}

/** `1200 пт`, `1200р пт`, `1.2к пт`, `1200, пт`, `1200 (пт)`. */
function isAfterAmount(tokens: readonly Token[], index: number): boolean {
  const place = /^[,.(-]$/.test(tokens[index - 1]?.key ?? "") ? index - 2 : index - 1;
  const previous = tokens[place];
  if (previous?.key === THOUSANDS) return tokens[place - 1]?.kind === "number";
  return previous?.kind === "number" || currencyWord(previous) !== null;
}

function isLast(tokens: readonly Token[], index: number): boolean {
  return tokens.slice(index + 1).every((token) => token.kind === "mark");
}

type Span = { readonly unit: "week" | "month" | "year"; readonly steps: number; readonly end: number };

const TIMES: readonly (readonly [RegExp, number])[] = [
  [/^позапрошл/, -2],
  [/^(?:прошл|минувш|предыдущ|той$|том$)/, -1],
  [/^(?:эт(?:ой|ом|ого)$|текущ)/, 0],
  [/^(?:следующ|будущ)/, 1],
];

/** `на прошлой неделе`, `прошлого месяца`, `в этом году`, `следующего месяца`: how far from now, and in what. */
function spanSaid(tokens: readonly Token[], start: number): Span | null {
  const lead = /^(?:на|во?)$/.test(tokens[start]?.key ?? "") ? 1 : 0;
  const steps = TIMES.find(([pattern]) => pattern.test(tokens[start + lead]?.key ?? ""))?.[1];
  const word = tokens[start + lead + 1]?.key ?? "";
  const unit = /^недел[еи]$/.test(word)
    ? "week"
    : /^месяц[еа]$/.test(word)
      ? "month"
      : /^год[уа]$/.test(word) && "year";
  return steps === undefined || unit === false ? null : { unit, steps, end: start + lead + 2 };
}

/** `в среду на прошлой неделе`, `в прошлом месяце 5 числа`, `5 ноября прошлого года`: the day and what it was in. */
function dayWithin(tokens: readonly Token[], start: number, today: string): Found | null {
  const before = spanSaid(tokens, start);
  const at = before?.end ?? start;
  const day = weekdayAt(tokens, at, today) ?? calendarAt(tokens, at, today);
  const span = before ?? (day === null ? null : spanSaid(tokens, day.end));
  if (day === null || span === null) return null;
  const { said } = day;
  const end = Math.max(day.end, span.end);
  if (span.unit === "week") {
    const isWeekday = said.type === "weekday";
    return isWeekday ? exact(addDays(mondayOf(today), said.weekday + span.steps * 7), start, end) : null;
  }
  if (said.type !== "calendar" || said.year !== undefined || (span.unit === "year") !== (said.month !== undefined)) {
    return null;
  }
  const { year, month } = partsOf(shift(today, span.steps, span.unit));
  return { said: { ...said, year, month: said.month ?? month }, start, end };
}

const SPANS: readonly (readonly [RegExp, "day" | "week" | "month" | "year"])[] = [
  [/^(?:день|дня|дней|дн)$/, "day"],
  [/^недел[яюиь]$/, "week"],
  [/^месяц(?:а|ев)?$/, "month"],
  [/^(?:год|года|лет)$/, "year"],
];

export function spanOf(key: string | undefined): "day" | "week" | "month" | "year" | null {
  return SPANS.find(([pattern]) => pattern.test(key ?? ""))?.[1] ?? null;
}

/** `3 дня назад`, `неделю назад`, `через 2 дня`. */
function agoAt(tokens: readonly Token[], start: number, today: string): Found | null {
  const ahead = tokens[start]?.key === "через";
  const from = ahead ? start + 1 : start;
  const count = readCount(tokens, from);
  const at = count?.end ?? from;
  if (/^(?:час(?:а|ов)?|полчаса|минут[уы]?)$/.test(tokens[at]?.key ?? "") && tokens[at + 1]?.key === "назад") {
    return exact(today, start, at + 2);
  }
  if (tokens[at]?.key === "полгода" && tokens[at + 1]?.key === "назад") {
    return exact(shift(today, -6, "month"), start, at + 2);
  }
  const span = spanOf(tokens[at]?.key);
  // `дня два назад` is about two days.
  const about = count === null && !ahead && span !== null ? readCount(tokens, at + 1) : null;
  if (about !== null && span !== null && tokens[about.end]?.key === "назад") {
    return exact(shift(today, -about.count, span), start, about.end + 1);
  }
  if (span === null || (!ahead && tokens[at + 1]?.key !== "назад")) return null;
  // `кофе 350 месяц назад`: the number is the amount, or it would be `месяцев`.
  if (
    count !== null &&
    /^(?:день|неделю|месяц|год)$/.test(tokens[at]?.key ?? "") &&
    !/(?:^|[^1])1$/.test(String(count.count))
  ) {
    return null;
  }
  const steps = (count?.count ?? 1) * (ahead ? 1 : -1);
  return exact(shift(today, steps, span), start, ahead ? at + 1 : at + 2);
}

/** Months and years keep the day of the month, or take the last one the shorter month has. */
export function shift(day: string, steps: number, span: "day" | "week" | "month" | "year"): string {
  if (span === "day" || span === "week") return addDays(day, steps * (span === "day" ? 1 : 7));
  const { year, month, day: date } = partsOf(day);
  const index = year * 12 + month - 1 + steps * (span === "month" ? 1 : 12);
  const target = { year: Math.floor(index / 12), month: (index % 12) + 1 };
  return dayOf(target.year, target.month, Math.min(date, lengthOf(target)));
}

/** `5 ноября`, `5-го`, `5 числа`, `пятого`, `пятого ноября 2025 года`. */
function calendarAt(tokens: readonly Token[], start: number, today: string): Found | null {
  const ordinal = readOrdinal(tokens, start);
  const digits = /^\d{1,2}$/.test(tokens[start]?.key ?? "") ? Number(tokens[start]?.key) : null;
  const day = ordinal?.day ?? digits;
  if (day === null) return null;
  const suffix = ordinal === null ? ordinalSuffix(tokens, start + 1) : 0;
  let end = ordinal?.end ?? start + 1 + suffix;
  const month = monthOf(tokens[end]?.key);
  if (month === null) {
    const counted = /^числ[аоу]?$/.test(tokens[end]?.key ?? "");
    const alone = suffix > 0 || (ordinal !== null && isOrdinalDay(tokens, start, end));
    if (!counted && (!alone || NOT_A_DAY.test(tokens[end]?.key ?? ""))) return null;
    return { said: { type: "calendar", day }, start, end: counted ? end + 1 : end };
  }
  end += 1;
  const year = yearAt(tokens, start, end, today);
  if (year === null) return { said: { type: "calendar", day, month }, start, end };
  const named = /^(?:года|год|г)$/.test(tokens[end + 1]?.key ?? "");
  return { said: { type: "calendar", day, month, year }, start, end: end + (named ? 2 : 1) };
}

/** `пятого такси 1200`, `аренда 45000 пятого`, `аренда пятого 45000`, but not `кружок второго ребёнка 3000`. */
function isOrdinalDay(tokens: readonly Token[], start: number, end: number): boolean {
  if (!/[ео]го$/.test(tokens[end - 1]?.key ?? "")) return false;
  const next = tokens[end];
  if (isLast(tokens, end - 1)) return start === 0 || isAfterAmount(tokens, start);
  if (next?.kind === "number") return true;
  return (
    start === 0 &&
    (!/[ая]$/.test(next?.key ?? "") || isExactThing(next?.key ?? "") || INCOME_NOUNS.has(next?.key ?? ""))
  );
}

/** A bare number that can be a day of the month, with its ending when it has one: `5`, `5-е`, `10-го`, `пятое`. */
export function dayNumberAt(
  tokens: readonly Token[],
  start: number,
): { readonly day: number; readonly end: number } | null {
  const ordinal = readOrdinal(tokens, start);
  if (ordinal !== null) return ordinal;
  const token = tokens[start];
  if (token === undefined || token.fixed || !/^(?:[1-9]|[12]\d|3[01])$/.test(token.key)) return null;
  const dative = tokens[start + 1]?.key === "-" && tokens[start + 2]?.key === "м" ? 2 : 0;
  return { day: Number(token.key), end: start + 1 + (dative || ordinalSuffix(tokens, start + 1)) };
}

/** Monday first: `к пятнице` and `до пятницы`. */
const WEEKDAYS_BY = [
  "понедельнику понедельника",
  "вторнику вторника",
  "среде среды",
  "четвергу четверга",
  "пятнице пятницы",
  "субботе субботы",
  "воскресенью воскресенья",
].map((line) => line.split(" "));

/** Parts of a month. The last day is said as 31, and a shorter month ends earlier. */
const PARTS_OF_MONTH: readonly (readonly [RegExp, number])[] = [
  [/^начал[аоеу]$/, 1],
  [/^середин[аеуы]$/, 15],
  [/^кон(?:ец|ц[аеу])$/, 31],
];

/**
 * When something is due, in the words only a plan has: `к пятнице`, `до 20 числа`, `в конце месяца`, and the last day
 * of `с 1 по 5 число` and `5-10 числа`.
 */
export function dueAt(tokens: readonly Token[], start: number, today: string): Found | null {
  const key = tokens[start]?.key ?? "";
  const range = /^(\d{1,2})-(\d{1,2})$/.exec(key);
  if (range !== null) {
    const last = [{ text: "", key: range[2] ?? "", kind: "number", index: -1, spaced: true } as const];
    const found = calendarAt([...last, ...tokens.slice(start + 1)], 0, today);
    return found === null ? null : { said: found.said, start, end: start + found.end };
  }
  if (/^последн/.test(key) && /^(?:день|дня|числ[оа])$/.test(tokens[start + 1]?.key ?? "")) {
    return { said: { type: "calendar", day: 31 }, start, end: start + (tokens[start + 2]?.key === "месяца" ? 3 : 2) };
  }
  if (/^со?$/.test(key)) {
    const first = dayNumberAt(tokens, start + 1);
    const last = first !== null && /^(?:по|до)$/.test(tokens[first.end]?.key ?? "") ? first.end + 1 : null;
    if (last === null) return null;
    const bare = dayNumberAt(tokens, last);
    const found = calendarAt(tokens, last, today);
    if (found !== null) return { ...found, start };
    return bare === null ? null : { said: { type: "calendar", day: bare.day }, start, end: bare.end };
  }
  if (!/^(?:во?|к|ко|до)$/.test(key)) return null;
  const day = PARTS_OF_MONTH.find(([pattern]) => pattern.test(tokens[start + 1]?.key ?? ""))?.[1];
  const month = monthOf(tokens[start + 2]?.key);
  if (day !== undefined && month !== null) {
    const length = lengthOf({ year: partsOf(today).year, month });
    return { said: { type: "calendar", day: Math.min(day, length), month }, start, end: start + 3 };
  }
  if (day !== undefined && tokens[start + 2]?.key === "месяца") {
    return { said: { type: "calendar", day }, start, end: start + 3 };
  }
  if (/^во?$/.test(key)) return null;
  const weekday = WEEKDAYS_BY.findIndex((forms) => forms.includes(tokens[start + 1]?.key ?? ""));
  if (weekday !== -1) return { said: { type: "weekday", weekday, which: "nearest" }, start, end: start + 2 };
  const found = dayAt(tokens, start + 1, today);
  return found === null ? null : { ...found, start };
}

/** `5 ноября 2025 такси 500` has a year in it, `5 ноября 2000 такси` has an amount. */
function yearAt(tokens: readonly Token[], start: number, at: number, today: string): number | null {
  const key = tokens[at]?.key ?? "";
  if (!/^20\d{2}$/.test(key) || Math.abs(Number(key) - partsOf(today).year) > 10) return null;
  if (/^(?:года|год|г)$/.test(tokens[at + 1]?.key ?? "")) return Number(key);
  const others = tokens.filter((token, index) => (index < start || index > at) && token.kind !== "mark");
  const spent = others.length === 0 || others.some((token) => token.kind === "number");
  return spent && currencyWord(tokens[at + 1]) === null ? Number(key) : null;
}

/** Tokens taken by `-го`, `го`, `-е` after a digit. */
function ordinalSuffix(tokens: readonly Token[], at: number): number {
  const dash = tokens[at]?.key === "-" && tokens[at]?.spaced === false ? 1 : 0;
  const ending = tokens[at + dash];
  return ending?.spaced === false && /^(?:ого|его|го|ое|е|ому|му)$/.test(ending.key) ? dash + 1 : 0;
}

/** `05.11`, `5/11`, `05.11.2025`, `5.9.2025`, `2025-11-05`, and `5.9` where it cannot be a price or a quantity. */
function writtenDate(tokens: readonly Token[], start: number): Found | null {
  const token = tokens[start];
  if (token?.kind !== "number") return null;
  // `рассрочка 3/12 3000`: the third payment of twelve.
  if (/\/12$/.test(token.key) && /^(?:рассрочк|платеж|взнос)/.test(tokens[start - 1]?.key ?? "")) return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(token.key);
  const short = isShortDate(tokens, start) ? /^(\d{1,2})[./](\d)$/.exec(token.key) : null;
  const full =
    short ?? /^(\d{1,2})[./-](\d{2})$/.exec(token.key) ?? /^(\d{1,2})[./-](\d{1,2})[./-](\d{4}|\d{2})$/.exec(token.key);
  const [day = 0, month = 0, year] = iso ? [iso[3], iso[2], iso[1]].map(Number) : (full?.slice(1).map(toYear) ?? []);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  // `1.1.1500` is no day of anybody's budget.
  if (year !== undefined && year < 2000) return null;
  const named = year && tokens[start + 1]?.key === "г" ? 1 : 0;
  return { said: { type: "calendar", day, month, ...(year ? { year } : {}) }, start, end: start + 1 + named };
}

const MEASURE =
  /^(?:[kк%х]|тыс.*|млн|кг|кило.*|гр?|грам.*|м?л|литр.*|[см]?м|метр.*|км|ч|час.*|мин.*|шт.*|пач.*|порци.*|год.*|лет|по)$/;

/**
 * `5.9`: right after the amount at the end (`такси 1200 5.9`), or before what was bought (`5.9 такси 1200`).
 * `1.5 литра молока 200` and `1.5 пиццы 900` say how much, and `1/2 пиццы` is a half.
 */
function isShortDate(tokens: readonly Token[], start: number): boolean {
  const key = tokens[start]?.key ?? "";
  const [first = 0, second = 0] = key.split(/[./]/).map(Number);
  if (key.includes("/") && first < second) return false;
  if (start > 0) return isLast(tokens, start) && isAfterAmount(tokens, start);
  const next = tokens[1]?.key ?? "";
  const isPart = second === 5 && first < 10 && /[аяыи]$/.test(next) && !isExactThing(next);
  return !isPart && !MEASURE.test(next) && currencyWord(tokens[1]) === null;
}

/**
 * `на прошлой неделе`, `в прошлом месяце`, `на выходных`, `в октябре`: no day is said, so the last one of that
 * stretch keeps the entry in the right week and month.
 */
export function stretchAt(tokens: readonly Token[], start: number, today: string): Found | null {
  if (tokens[start]?.key === "за") return weekendAt(tokens, start, today);
  if (!/^(?:на|во?)$/.test(tokens[start]?.key ?? "")) return null;
  const word = tokens[start + 1]?.key ?? "";
  const now = partsOf(today);
  const span = spanSaid(tokens, start);
  if (span !== null && span.steps > 0) return exact(shift(today, 1, span.unit), start, span.end);
  if (span !== null && span.steps < 0) {
    const next = shift(
      span.unit === "week" ? mondayOf(today) : dayOf(now.year, now.month, 1),
      span.steps + 1,
      span.unit,
    );
    return exact(addDays(span.unit === "year" ? `${next.slice(0, 4)}-01-01` : next, -1), start, span.end);
  }
  if (/^(?:следующ|будущ)их$/.test(word) && tokens[start + 2]?.key === "выходных") {
    return exact(shift(today, 1, "week"), start, start + 3);
  }
  const weekend = weekendAt(tokens, start, today);
  if (weekend !== null) return weekend;
  const past = PAST.test(word);
  const next = past ? (tokens[start + 2]?.key ?? "") : word;
  const end = start + (past ? 3 : 2);
  const month = monthOf(next);
  // `в октябре`, said in November. `отпуск в мае` may well be the next one, so it stays in the note.
  if (month !== null && /е$/.test(next) && tokens[end]?.key.startsWith("20") !== true) {
    const last = [previousMonth(now), previousMonth(previousMonth(now))].find((recent) => recent.month === month);
    if (last !== undefined) return exact(dayOf(last.year, last.month, lengthOf(last)), start, end);
  }
  return null;
}

const PAST = /^(?:прошл|прошедш|минувш|предыдущ)/;

/** `на выходных`, `за выходные`, `в эти выходные`: the last Sunday, or today when they have begun. */
function weekendAt(tokens: readonly Token[], start: number, today: string): Found | null {
  const word = tokens[start + 1]?.key ?? "";
  const past = PAST.test(word);
  const at = past || /^эт(?:и|их)$/.test(word) ? start + 2 : start + 1;
  const name = tokens[at]?.key ?? "";
  // `дом на выходные` is what was paid for.
  if (!/^выходны[ех]$/.test(name) || (tokens[start]?.key === "на" && name !== "выходных")) return null;
  const sunday = addDays(mondayOf(today), 6);
  const begun = addDays(sunday, -1) <= today && !past;
  return exact(begun ? today : addDays(sunday, -7), start, at + 1);
}

type SaidMonth = CalendarMonth & { readonly start: number; readonly end: number };

/**
 * The month in `в октябре …`, `октябрь …`, for the day numbers said with it. It may be still to come.
 */
export function monthSaidIn(tokens: readonly Token[], today: string): SaidMonth | null {
  const within = tokens.findIndex(({ key }, index) => /^во?$/.test(key) && monthOf(tokens[index + 1]?.key) !== null);
  const start = Math.max(within, 0);
  const place = within === -1 ? 0 : within + 1;
  const month = monthOf(tokens[place]?.key);
  if (month === null) return null;
  const said: SaidDay = { type: "calendar", day: 1, month };
  const now = partsOf(today);
  const coming = isToCome(said, today) ? comingMonth(said, today) : null;
  return { start, end: place + 1, month, year: coming?.year ?? (month > now.month ? now.year - 1 : now.year) };
}

/** The third part of a date is a year, and `25` is 2025. */
function toYear(part: string | undefined, place: number): number {
  return place < 2 || part === undefined ? Number(part ?? 0) : Number(part) + (part.length === 2 ? 2000 : 0);
}

/**
 * The day an entry belongs to: the latest such day. A day that is still to come is a slip or a plan, not a purchase
 * made a year ago, so `1 декабря` said on the 12th of November is refused.
 */
export function pastDay(said: SaidDay, today: string): { readonly day: string } | { readonly problem: DayProblem } {
  return isToCome(said, today) ? { problem: "future_date" } : latestDay(said, today);
}

/**
 * Whether a date without a year is still ahead: it comes within a month, or later this year and nearer than it was
 * last year. `3 марта` said in November was this March.
 */
function isToCome(said: SaidDay, today: string): boolean {
  const days = daysAhead(said, today);
  return days <= 31 || (days <= 182 && comingMonth(said, today)?.year === partsOf(today).year);
}

/** `вчера`, `3 дня назад`, `в октябре`, while `5 числа` and `в пятницу` may be still to come. */
export function isPast(said: SaidDay | null, today: string): boolean {
  return said?.type === "exact" && said.day < today;
}

/** How far the coming day is when a month was said without a year and that day has not been yet. */
export function daysAhead(said: SaidDay, today: string): number {
  if (said.type !== "calendar" || said.month === undefined || said.year !== undefined) return Infinity;
  const coming = comingMonth(said, today);
  if (coming === null) return Infinity;
  const days = (Date.parse(dayOf(coming.year, coming.month, coming.day)) - Date.parse(today)) / 86_400_000;
  return days > 0 ? days : Infinity;
}

/** The latest such day that is not in the future. */
export function latestDay(said: SaidDay, today: string): { readonly day: string } | { readonly problem: DayProblem } {
  if (said.type === "exact") return said.day > today ? { problem: "future_date" } : { day: said.day };
  if (said.type === "weekday") {
    if (said.which === "next") return { problem: "future_date" };
    const day = addDays(mondayOf(today), said.weekday);
    // `в прошлую пятницу` said on a Friday is a week ago; `в пятницу` is today.
    return { day: day > today || (said.which === "last" && day === today) ? addDays(day, -7) : day };
  }
  const now = partsOf(today);
  if (said.day < 1 || said.day > 31) return { problem: "no_such_day" };
  if (said.month === undefined) {
    let month: CalendarMonth = now;
    if (said.day > now.day) month = previousMonth(month);
    while (said.day > lengthOf(month)) month = previousMonth(month);
    return { day: dayOf(month.year, month.month, said.day) };
  }
  const ahead = said.month > now.month || (said.month === now.month && said.day > now.day);
  const month = { year: said.year ?? (ahead ? now.year - 1 : now.year), month: said.month };
  if (said.day > lengthOf(month)) return { problem: "no_such_day" };
  const day = dayOf(month.year, month.month, said.day);
  return day > today ? { problem: "future_date" } : { day };
}

/** The first month, from today on, in which that day has not passed yet. Null for a day that cannot come. */
export function comingMonth(said: SaidDay, today: string): (CalendarMonth & { readonly day: number }) | null {
  if (said.type !== "calendar") {
    const day = said.type === "exact" ? said.day : nextWeekday(said, today);
    return day < today ? null : partsOf(day);
  }
  const now = partsOf(today);
  if (said.day < 1 || said.day > 31) return null;
  if (said.month === undefined) {
    const passed = Math.min(said.day, lengthOf(now)) < now.day;
    return { ...(passed ? nextMonth(now) : { year: now.year, month: now.month }), day: said.day };
  }
  const passed = said.month < now.month || (said.month === now.month && said.day < now.day);
  const month = { year: said.year ?? (passed ? now.year + 1 : now.year), month: said.month };
  if (said.day > lengthOf(month) || dayOf(month.year, month.month, said.day) < today) return null;
  return { ...month, day: said.day };
}

function nextWeekday(said: SaidDay & { readonly type: "weekday" }, today: string): string {
  const day = addDays(mondayOf(today), said.weekday);
  if (said.which === "last") return addDays(day, -7);
  return day < today || said.which === "next" ? addDays(day, 7) : day;
}

/** Words about the hour. The entry keeps the time it was written at, so they say nothing. */
const HOURS = wordSet("утром вечером ночью днем сейчас недавно");
/** `в`, `за` and `числа` go with the day; after these the day belongs to what was bought: `билеты на 12 ноября`. */
const PART_OF_NOTE = wordSet("на до к ко от с со по после перед про");

export type Dated = {
  readonly rest: readonly Token[];
  readonly said: SaidDay | null;
  /** The day stands before everything else, so it covers the whole line: `вчера кофе 350, булка 120`. */
  readonly leading: boolean;
  /** Two different days are said: `вчера кофе 200 сегодня обед 700`. */
  readonly several: boolean;
};

/** Stands beside a lone `5.11` so that `peelDay` reads it as a day: next to an amount it is one. */
export const companion: Token = { text: "1", key: "1", kind: "number", index: -1, spaced: true };

/**
 * Takes the day of an entry out of a line, wherever it stands. With `coins` the usual prices look like `5.10`, so
 * that is a day only next to a price.
 */
export function peelDay(tokens: readonly Token[], today: string, coins = false): Dated {
  if (tokens.length > LONGEST_ENTRY) return { rest: tokens, said: null, leading: false, several: false };
  let rest = fixHourRange(peelHours(tokens));
  let said: SaidDay | null = null;
  let leading = false;
  let several = false;
  for (let index = 0, taken = -1; index < rest.length; ) {
    const found = dayAt(rest, index, today) ?? stretchAt(rest, index, today);
    if (found === null || !isDayHere(rest, found, coins)) {
      index += 1;
      continue;
    }
    const before = rest[index - 1]?.key ?? "";
    // `продукты 890 от 3 ноября` is a receipt of that day.
    const receipt = before === "от" && isAfterAmount(rest, index - 1);
    const joined = before === "и" && isDayOfNote(rest, index - 2);
    if ((PART_OF_NOTE.has(before) && !receipt) || joined || isEventDay(rest, found, today)) {
      rest = rest.map((token, place) =>
        place >= found.start - (joined ? 2 : 0) && place < found.end ? { ...token, fixed: true } : token,
      );
      if (before === "по") rest = fixRangeStart(rest, index - 2);
      index = found.end;
      continue;
    }
    const start = receipt || /^(?:за|во?)$/.test(before) ? index - 1 : index;
    leading ||= start === 0;
    several ||= said !== null && start !== taken;
    // `в субботу 7 ноября`: the date is more exact than the weekday.
    if (said === null || found.said.type === "calendar") said = found.said;
    rest = without(rest, start, found.end);
    index = start;
    taken = start;
  }
  // `в октябре аренда 65000 1-го`: the first of October.
  const month = said?.type === "calendar" && said.month === undefined ? monthSaidIn(tokens, today) : null;
  if (said?.type !== "calendar" || month === null) return { rest, said, leading, several };
  const place = monthSaidIn(rest, today);
  // `отпуск в мае 50000 5-го` was paid on the last fifth.
  if (place !== null && place.start > 0 && !isAfterAmount(rest, place.start)) return { rest, said, leading, several };
  return {
    rest: place === null ? rest : without(rest, place.start, place.end),
    said: { ...said, month: month.month, year: month.year },
    leading,
    several: false,
  };
}

/** `билеты на 5 и 6 ноября`, `билеты на субботу и воскресенье`: the first of two days, and what holds for it holds for both. */
function isDayOfNote(tokens: readonly Token[], index: number): boolean {
  const token = tokens[index];
  if (token?.fixed === true) return true;
  const isDay = /^\d{1,2}$/.test(token?.key ?? "") || isWeekday(token?.key);
  return isDay && PART_OF_NOTE.has(tokens[index - 1]?.key ?? "");
}

/** `билеты на концерт 5 декабря`, said in November: the day of the concert, not a purchase made a year ago. */
function isEventDay(tokens: readonly Token[], found: Found, today: string): boolean {
  const { said } = found;
  if (said.type !== "calendar" || said.month === undefined || said.year !== undefined) return false;
  const now = partsOf(today);
  const ahead = said.month > now.month || (said.month === now.month && said.day > now.day);
  const phrase = tokens.slice(Math.max(0, found.start - 4), found.start);
  const place = phrase.findIndex((token) => /^(?:на|в)$/.test(token.key));
  const words = phrase.slice(place + 1);
  return ahead && place > 0 && words.length > 0 && words.every((token) => token.kind === "word");
}

/** `парковка с 9 до 12 300`: neither number of the range is money. */
function fixHourRange(tokens: readonly Token[]): readonly Token[] {
  const isShort = (index: number) => /^(?:\d|[12]\d|3[01])$/.test(tokens[index]?.key ?? "");
  const start = tokens.findIndex((token, index) => {
    return /^со?$/.test(token.key) && isShort(index + 1) && /^(?:до|по)$/.test(tokens[index + 2]?.key ?? "");
  });
  if (start === -1 || !isShort(start + 3)) return tokens;
  return tokens.map((token, index) => (index === start + 1 || index === start + 3 ? { ...token, fixed: true } : token));
}

/** `с 1 по 15 ноября`: the first number of the range is not the amount either. */
function fixRangeStart(tokens: readonly Token[], index: number): readonly Token[] {
  if (!/^со?$/.test(tokens[index - 1]?.key ?? "")) return tokens;
  return tokens.map((token, place) => (place === index ? { ...token, fixed: true } : token));
}

/**
 * `5.11` is a day only next to an amount: `12.50 кофе` has none left. Between words it is a day when the other
 * numbers are whole, so `кофе 3.50 булка 2.10` keeps both prices.
 */
function isDayHere(tokens: readonly Token[], found: Found, coins: boolean): boolean {
  const token = tokens[found.start];
  if (found.start > 0 && token?.kind === "number" && tokens[found.start + 1]?.key === "е") {
    return !isPricedInEuros(tokens, found);
  }
  if (token?.kind !== "number" || !/^\d{1,2}\.\d{1,2}$/.test(token.key)) return true;
  const ends = isLast(tokens, found.start);
  if (currencyWord(tokens[found.end]) !== null) return false;
  // `такси 12 евро 5.11`: that currency has its number already, while `кофе € 5.11` is a price.
  if (currencyWord(tokens[found.start - 1]) !== null && !(ends && isCounted(tokens, found.start - 1))) return false;
  if (/^(?:[+*%х]|[kк]|тыс|кг|г|л|мл|по)$/.test(tokens[found.end]?.key ?? "")) return false;
  if (coins && !isPricedBesides(tokens, found)) return false;
  const others = tokens.flatMap((other, index) => {
    if (index === found.start || other.fixed) return [];
    if (other.kind === "number") return parseNumeral(other.key) === null ? [] : [other.key];
    return other.kind === "word" && readNumber(tokens, index) !== null ? ["1"] : [];
  });
  if (others.length === 0) return false;
  const whole = others.every((key) => /^\d+$/.test(key));
  // `5.9 такси 1200` has the month in one digit, and `3.5 кофе 2` is a price and a count.
  if (found.start === 0) return /\.\d\d$/.test(token.key) || (whole && others.some((key) => +key > +token.key));
  return whole || token.key.startsWith("0") || (ends && isAfterAmount(tokens, found.start));
}

/**
 * `ужин 25е`, `кофе 3е такси 10е`, `ужин 25е чаевые 200` cost so many euros, while `кофе 350 25е`, `обед 25е 900` and
 * `такси 700 домой 25е` have their price.
 */
function isPricedInEuros(tokens: readonly Token[], { start, end }: Found): boolean {
  const others = tokens.flatMap(({ kind }, index) => (kind === "number" && index !== start ? [index] : []));
  if (others.length === 0) return true;
  const [before, after] = [tokens[start - 1], tokens[end]];
  const isEuro = (index: number) => tokens[index + 1]?.key === "е";
  if (end > start + 2 || before?.kind !== "word" || before.key === "е") return false;
  if (after?.kind === "number" && !isEuro(end)) return false;
  if (others.some(isEuro)) return true;
  if (after === undefined) return isKnownThing(before.key);
  return after.kind === "word" && !PREPOSITIONS.has(after.key) && !isAccountWord(after.key);
}

/** Whether a number besides the one at `found` can be the price: none in `2 кофе 5.10`, `автобус 7 2.10`. */
function isPricedBesides(line: readonly Token[], found: Found): boolean {
  const { tokens, start, end } = clauseOf(line, found);
  const rest = without(tokens, start, end);
  const isPaidFor = tokens[start - 1]?.key === "за";
  return scanAmounts(rest, new Set()).some((item) => {
    // A route is whole, and a fare may be not: `автобус 2.10 5.11`.
    const isPrice = !item.weak || item.value.scale === 2;
    // `кофе 2 за 5.10`.
    return isPrice && !tellsHowMany(rest, item) && !(isPaidFor && item.end === start - 1 && isFew(item));
  });
}

/** `картой 2 кофе 5.10, налом хлеб 3`: a price after the comma is of another purchase, unless `5.10` stands alone. */
function clauseOf(tokens: readonly Token[], { start, end }: Pick<Found, "start" | "end">) {
  const commas = tokens.flatMap((token, index) => (token.key === "," ? [index] : []));
  const from = Math.max(0, ...commas.filter((index) => index < start).map((index) => index + 1));
  const to = Math.min(tokens.length, ...commas.filter((index) => index >= end));
  const isAlone = from === start && to === end;
  return isAlone ? { tokens, start, end } : { tokens: tokens.slice(from, to), start: start - from, end: end - from };
}

/** `утром`, `только что`, `в 18:30`, `в 10 утра`. */
function peelHours(tokens: readonly Token[]): readonly Token[] {
  return tokens.filter((token, index) => {
    const next = tokens[index + 1]?.key;
    const previous = tokens[index - 1]?.key;
    if (HOURS.has(token.key))
      return /^прошл/.test(previous ?? "") || (token.key === "днем" && /^рожд/.test(next ?? ""));
    // `этой ночью такси 900`.
    if (/^эт(?:ой|им)$/.test(token.key)) return !/^(?:ночью|утром|вечером|днем)$/.test(next ?? "");
    // `кофе в обед`, while `в обед 500` names the meal.
    if ((token.key === "в" && next === "обед") || (token.key === "обед" && previous === "в")) return !namesMore(tokens);
    if (token.key === "на" && next === "днях") return false;
    if (token.key === "днях") return previous !== "на";
    if (token.key === "с") return next !== "утра";
    if (token.key === "утра" && tokens[index - 1]?.key === "с") return false;
    if (token.key === "только") return next !== "что";
    if (token.key === "что") return tokens[index - 1]?.key !== "только";
    return !isPartOfTime(tokens, index);
  });
}

function namesMore(tokens: readonly Token[]): boolean {
  return tokens.some((token) => token.kind === "word" && isKnownThing(token.key) && token.key !== "обед");
}

function isPartOfTime(tokens: readonly Token[], index: number): boolean {
  const isTime = (at: number) => {
    const key = tokens[at]?.key ?? "";
    // `в 14.30` cannot be a day.
    return (
      /^\d{1,2}:\d{2}$/.test(key) ||
      (/^(?:1?\d|2[0-3])\.(?:1[3-9]|[2-5]\d|00)$/.test(key) && tokens[at - 1]?.key === "в")
    );
  };
  const isHour = (at: number) => {
    if (!/^\d{1,2}$/.test(tokens[at]?.key ?? "")) return false;
    // `отель 3 ночи` is a stay, `в 3 ночи` is a time.
    const half = tokens[at + 1]?.key;
    return half === "утра" || half === "вечера" || (half === "ночи" && tokens[at - 1]?.key === "в");
  };
  const lead = /^(?:в|к|около)$/.test(tokens[index]?.key ?? "") ? index + 1 : index;
  return isTime(lead) || isHour(lead) || isHour(index - 1) || isBareHour(tokens, lead);
}

/** `кофе 350 в 9`: an hour, because the amount is already there. `вышло в 9` keeps its only number. */
function isBareHour(tokens: readonly Token[], at: number): boolean {
  const next = tokens[at + 1];
  if (!/^(?:1?\d|2[0-4])$/.test(tokens[at]?.key ?? "") || tokens[at - 1]?.key !== "в") return false;
  // `вчера в 9 кофе 350` says the hour too.
  const ends = next === undefined || next.kind === "mark" || OFFSETS[tokens[at - 2]?.key ?? ""] !== undefined;
  return ends && tokens.some((token, index) => token.kind === "number" && index !== at && !token.fixed);
}

export function partsOf(day: string): CalendarMonth & { readonly day: number } {
  const parts = parseDay(day);
  if (parts === null) throw new RangeError(`Not a calendar day: ${day}`);
  return parts;
}

export function lengthOf(month: CalendarMonth): number {
  return new Date(Date.UTC(month.year, month.month, 0)).getUTCDate();
}

export function nextMonth(month: CalendarMonth): CalendarMonth {
  return month.month === 12 ? { year: month.year + 1, month: 1 } : { year: month.year, month: month.month + 1 };
}

function previousMonth(month: CalendarMonth): CalendarMonth {
  return month.month === 1 ? { year: month.year - 1, month: 12 } : { year: month.year, month: month.month - 1 };
}
