import { addDays, mondayOf } from "../days.js";
import { type Candidate, scanAmounts } from "./amounts.js";
import { hasCoins } from "./currencies.js";
import { dayAt, isWeekday, monthOf } from "./dates.js";
import { isWithoutPower } from "./goods.js";
import { isOfAccount, type Setting } from "./setting.js";
import { sizeOf } from "./shapes.js";
import { joinTokens, keyOf, type Token, tokenize } from "./tokens.js";
import { PREPOSITIONS } from "./words.js";

const LONGEST = 200;
/** A day takes no more words than this: `в прошлую среду 5 ноября 2025 года`. */
const LONGEST_DAY = 8;
const JOINT = /^(?:[,:=–—-]|и|а)$/;
/** After a name a bare weekday may be a part of it: `чёрная пятница`. */
const ON: Token = { text: "в", key: "в", kind: "word", index: -1, spaced: true };
/** The day after these is not when it was paid: `билеты на 5 и 6 ноября`. */
const NOT_WHEN = /^(?:на|до|к|ко|от|с|со|по|после|перед|про)$/;

/** `зп каждый месяц 10-го и 25-го` is a plan. */
const REPEATS = /^(?:кажд|ежемес|ежене|ежедн|жду$)/;

type Tokens = readonly Token[];
type Day = { readonly start: number; readonly end: number; readonly tokens: Tokens };

/**
 * One name for several days. `обед пн 650 вт 700` has a price for each of them, `вчера и сегодня такси по 540` one
 * price for all, and `в субботу и воскресенье кафе 3600` what they cost together, which goes to the first day.
 */
export function cutByDay(text: string, setting: Setting): readonly string[] | null {
  const tokens = tokenize(withEachDay(text, setting.today));
  if (tokens.length > LONGEST || tokens.some((token) => token.kind === "tag" || REPEATS.test(token.key))) return null;
  const days = daysIn(tokens, setting);
  if (days.length < 2) return null;
  const taken = new Set(days.flatMap((day) => day.tokens));
  // `650 вт 700` has no watts.
  const spoken = tokens.map((token) => (taken.has(token) ? ({ ...token, key: ";", kind: "mark" } as const) : token));
  const amounts = scanAmounts(spoken, setting.held);
  const paid = amounts.filter((item) => !item.weak);
  return (
    pricedApart(tokens, days, paid, setting) ?? named(tokens, days, paid) ?? pricedAlike(tokens, days, paid, taken)
  );
}

/** `с понедельника по среду`, `пн-ср`, `с 9 по 11 ноября`. */
const RANGE = /(?<!\p{L}|\d)(?:со? )?(\p{L}+|\d{1,2}) ?(?:по|[-–—]) ?(\p{L}+|\d{1,2}(?= \p{L}))(?!\p{L}|\d)/iu;
const WEEK = [
  /^пн|^понед/,
  /^вт$|^вторн/,
  /^ср$|^сред[ыау]$/,
  /^чт|^четверг/,
  /^пт|^пятниц/,
  /^сб|^суб+от/,
  /^вс$|^воскрес/,
];

/** `с понедельника по среду обед по 650` has the price of each day, so the days are listed. Never over a week. */
function withEachDay(text: string, today: string): string {
  const range = / по \d/.test(text) ? RANGE.exec(text) : null;
  if (range === null) return text;
  const [whole, first = "", last = ""] = range;
  const [left, right] = [text.slice(0, range.index), text.slice(range.index + whole.length)];
  const isDated = /^\d+ \d/.test(`${first} ${last}`) && monthOf(tokenize(right)[0]?.key) !== null;
  const placeOf = (word: string) => (isDated ? Number(word) : WEEK.findIndex((day) => day.test(keyOf(word))));
  const [from, to] = [placeOf(first), placeOf(last)];
  if (from < 0 || to <= from || to - from > 6 || !/ по \d/.test(right)) return text;
  // On Thursday `пн-пт` was a week ago.
  const monday = addDays(mondayOf(today), addDays(mondayOf(today), to) > today ? -7 : 0);
  const days = Array.from({ length: to - from + 1 }, (_, index) => from + index);
  return `${left}${days.map((day) => (isDated ? day : addDays(monday, day))).join(", ")}${right}`;
}

/** `такси 540 вт обед 700 ср`: every price has its name before it and its day right after. */
function named(tokens: Tokens, days: readonly Day[], amounts: readonly Candidate[]): readonly string[] | null {
  if (amounts.length !== days.length || days.at(-1)?.end !== tokens.length) return null;
  const parts = days.map((day, index) => ({ day, amount: amounts[index], from: days[index - 1]?.end ?? 0 }));
  const isPaired = parts.every(({ day, amount, from }) => {
    const name = tokens[(amount?.start ?? 0) - 1];
    // `лампа 60 вт белая 700 пн`.
    const isPowered = tokens[day.start]?.key === "вт" && !isWithoutPower(name?.key ?? "");
    return amount?.end === day.start && amount.start > from && name?.kind === "word" && !isPowered;
  });
  return isPaired ? parts.map(({ day, from }) => textOf(tokens.slice(from, day.start), day.tokens)) : null;
}

/** `обед пн 650 вт 700 ср 540`, `обед 650 в пн, 700 в вт`: the pairs follow each other with nothing but accounts between. */
function pricedApart(
  tokens: Tokens,
  days: readonly Day[],
  amounts: readonly Candidate[],
  setting: Setting,
): readonly string[] | null {
  const pairs = days.flatMap((day, index) => {
    const amount = amounts[index];
    return amount === undefined ? [] : [{ day, amount }];
  });
  const [first] = pairs;
  if (first === undefined || amounts.length !== days.length) return null;
  const isDayFirst = first.day.start < first.amount.start;
  // `лампа 10 вт 700 пн`: a price after ten watts.
  const sizes = amounts.map(sizeOf);
  if (!isDayFirst && Math.max(...sizes) > Math.min(...sizes) * 20) return null;
  const starts = pairs.map(({ day, amount }) => (isDayFirst ? day.start : amount.start));
  const words = (from: number, to: number) => tokens.slice(from, to).filter((token) => !JOINT.test(token.key));
  const parts = pairs.map(({ day, amount }, index) => {
    const [one, other] = isDayFirst ? [day, amount] : [amount, day];
    const next = starts[index + 1] ?? tokens.length;
    const isWhole = one.end <= other.start && other.end <= next;
    const paid = tokens.slice(amount.start, amount.end);
    return { day, paid, isWhole, between: words(one.end, other.start), after: words(other.end, next) };
  });
  // `пн обед 650 вт 700`: the name may stand between the first day and its price.
  const name = [...tokens.slice(0, starts[0]), ...(isDayFirst ? (parts[0]?.between ?? []) : [])];
  const isTight = parts.every(({ isWhole, between, after }, index) => {
    return (
      isWhole &&
      (between.length === 0 || (isDayFirst && index === 0)) &&
      after.every((token) => isOfAccount(token, setting))
    );
  });
  // `пн 650 вт 700` names nothing, and `☕️ пн 650 вт 700` does.
  const isNamed = name.some(({ key, kind }) => kind === "emoji" || (kind === "word" && !PREPOSITIONS.has(key)));
  if (!isTight || !(isNamed || (isDayFirst && name.length === 0))) return null;
  // `обед пн 650 вт 700 картой`: said once at the end, the account is about all of them.
  const isShared = parts.slice(0, -1).every((part) => part.after.length === 0);
  const last = parts.at(-1)?.after ?? [];
  // Said first, a day covers the rest of the line as well, so it stays where it was.
  const isLeading = name[0] !== undefined && first.day.start < tokens.indexOf(name[0]);
  return parts.map(({ day, paid, after }) => {
    const words = isLeading ? [day.tokens, name] : [name, day.tokens];
    return textOf(...words, paid, isShared ? last : after);
  });
}

/** `вчера и сегодня такси по 540`, `вчера и сегодня такси 540 и 600`: the days are said together. */
function pricedAlike(
  tokens: Tokens,
  days: readonly Day[],
  amounts: readonly Candidate[],
  taken: ReadonlySet<Token>,
): readonly string[] | null {
  const [amount] = amounts;
  if (amount === undefined || !areJoined(tokens, days) || !areJoined(tokens, amounts)) return null;
  const [start, end] = [days[0]?.start ?? 0, days.at(-1)?.end ?? 0];
  const paidTo = amounts.at(-1)?.end ?? 0;
  // The text with one of the days and one of the amounts, each in its place.
  const withOne = (day: Day, { start: from, end: to }: Candidate) => {
    const isLeft = (index: number) => (index < start || index >= end) && (index < amount.start || index >= paidTo);
    const at = (index: number) => (index === start ? day.tokens : index === amount.start ? tokens.slice(from, to) : []);
    return textOf(
      tokens.flatMap((token, index) => [...at(index), ...(isLeft(index) && !taken.has(token) ? [token] : [])]),
    );
  };
  if (amounts.length > 1) {
    return amounts.length === days.length ? days.map((day, index) => withOne(day, amounts[index] ?? amount)) : null;
  }
  const isEach = tokens[amount.start]?.key !== "по" && tokens[amount.start - 1]?.key === "по";
  return (isEach ? days : days.slice(0, 1)).map((day) => withOne(day, amount));
}

/** Only `и` and commas stand between them, and nothing in `пн ср пт`. */
function areJoined(tokens: Tokens, items: readonly { readonly start: number; readonly end: number }[]): boolean {
  return items.every(({ start }, index) => {
    const gap = tokens.slice(items[index - 1]?.end ?? start, start);
    const areListed = isWeekday(tokens[start]?.key) && isWeekday(tokens[start - 1]?.key);
    return index === 0 || ((gap.length > 0 || areListed) && gap.every((token) => JOINT.test(token.key)));
  });
}

function textOf(...groups: readonly Tokens[]): string {
  return groups
    .map(joinTokens)
    .filter((text) => text !== "")
    .join(" ");
}

/** Every day said, wherever it stands. */
function daysIn(tokens: Tokens, setting: Setting): readonly Day[] {
  const days: Day[] = [];
  for (let index = 0; index < tokens.length; ) {
    const day = NOT_WHEN.test(tokens[index - 1]?.key ?? "") ? null : dayFrom(tokens, index, setting);
    if (day !== null) days.push(day);
    index = day?.end ?? index + 1;
  }
  return days;
}

function dayFrom(tokens: Tokens, start: number, setting: Setting): Day | null {
  const [token, joint] = [tokens[start], tokens[start + 1]];
  // `5 и 6 ноября`: the month is said once.
  if (/^(?:\d|[12]\d|3[01])$/.test(token?.key ?? "") && JOINT.test(joint?.key ?? "")) {
    const isName = start > 0 && hasCoins(setting.bareCurrency);
    const next = isName ? null : dayFrom(tokens, start + 2, setting);
    const month = next?.tokens.find((other) => monthOf(other.key) !== null);
    if (token !== undefined && month !== undefined) return { start, end: start + 1, tokens: [token, month] };
  }
  const found = dayAt(tokens.slice(start, start + LONGEST_DAY), 0, setting.today);
  if (found === null || token === undefined) return null;
  // `5.11` alone may as well be a price.
  if (/^\d+[.,]\d+$/.test(token.key)) return null;
  const said = tokens.slice(start, start + found.end);
  return { start, end: start + found.end, tokens: isWeekday(token.key) ? [ON, ...said] : said };
}
