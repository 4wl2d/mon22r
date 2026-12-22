import { type Candidate, chooseAmount, countsMany, LEFT, scanAmounts, startsWithCount } from "./amounts.js";
import { currencyWord, hasCoins } from "./currencies.js";
import { companion, dayAt, isWeekday, peelDay } from "./dates.js";
import type { Surroundings } from "./entries.js";
import { isPlaceForm } from "./forms.js";
import { thingsIn } from "./goods.js";
import { accountSaid, dayPart, LIST_OF_BALANCES, leadingAccount } from "./headings.js";
import { kindOf } from "./kinds.js";
import { namesModel } from "./numbered.js";
import { accountAt, categoryOf, isAnyAccount, isOfAccount, isPaidWith, type Setting } from "./setting.js";
import { sizeOf } from "./shapes.js";
import { isLatin, joinTokens, type Token, tokenize } from "./tokens.js";
import { isMovingWord, readTransfer } from "./transfers.js";
import {
  CONJUNCTIONS,
  FILLERS,
  GIVING_VERBS,
  INCOME_NOUNS,
  INCOME_VERBS,
  isSpendingVerb,
  noteOfVerb,
  PREPOSITIONS,
  wordSet,
} from "./words.js";

/** An exchange has two amounts and is still one entry. */
export const ONE_MOVE = /^(?:(?:об|по|раз|с)?мен(?:я|$|[ -])|с?конверт(?:ир|ац)|обмен(?:ник|ка) \d[^,]* \d)/i;
const LONGEST_RUN = 200;

export type RunOn = {
  readonly parts: readonly string[];
  /** The day or the account that was said once for all of them. */
  readonly said: Surroundings;
};

/** Not bought by themselves: `кредит 5000 осталось 30000`. */
const NOT_ITEMS = wordSet("осталось остаток остался осталась всего итого комиссия каждый каждая штука дошло");

/**
 * `кофе 350 булка 120 такси 900` and `90 хлеб 120 молоко`, without a single comma. Every part must look like a
 * purchase with one price, so `кроссовки 42 чехол 5000` and `купил телефон 35000 у Пети 500` stay whole.
 */
export function cutRunOn(text: string, setting: Setting): RunOn | null {
  if (ONE_MOVE.test(text)) return null;
  const words = tokenize(text);
  const typed = markDates(words);
  if (typed.length > LONGEST_RUN || typed.some((token) => token.kind === "tag")) return null;
  const dated = peelDay(typed, setting.today, hasCoins(setting.bareCurrency));
  const tokens = dated.rest;
  const amounts = pricesIn(tokens, setting);
  const apart = cutLeft(words, setting) ?? cutMove(words, setting);
  if (apart !== null) return apart;
  if (amounts.length < 2) return null;
  const days = placeDays(typed, tokens, amounts, setting);
  if (days === null) return null;
  for (const parts of [endingWithAmounts(tokens, amounts, setting), startingWithAmounts(tokens, amounts)]) {
    if (parts === null || !areItems(parts, setting)) continue;
    const account = accountSaid(tokens.slice(amounts.at(-1)?.end), setting);
    // `обед пн 650 ср 700 кофе 200`: another day begins with the second price.
    const changes = days.shared && parts.some(([first], index) => index > 0 && isWeekday(first?.key));
    const own = changes ? new Map([[0, typed.filter((token) => !tokens.includes(token))]]) : days.own;
    const day = days.shared && !changes ? dayPart(dated.said, setting) : {};
    return {
      parts: parts.map((part, index) => joinTokens(inOrder([...part, ...(own.get(index) ?? [])]))),
      said: { ...day, ...(account === null ? {} : { account }) },
    };
  }
  return null;
}

/** `хлеб 90 осталось 5000`, `хлеб 90 теперь 5000`: what is left stands by itself, as it does after a comma. */
function cutLeft(tokens: readonly Token[], setting: Setting): RunOn | null {
  const place = tokens.findIndex(({ key }, index) => index > 1 && (LEFT.test(key) || key === "теперь"));
  if (place === -1) return null;
  const previous = tokens[place - 1];
  // `хлеб 90 на карте осталось 5000`, `хлеб 90 итого осталось 5000`, while `90 на хлеб осталось 5000` tells what for.
  const isPlace = previous !== undefined && isOfAccount(previous, setting);
  const isPlaced = isPlace && /^(?:на|в)$/.test(tokens[place - 2]?.key ?? "");
  const start = place - (isPlaced ? 2 : /^(?:итого|всего)$/.test(previous?.key ?? "") ? 1 : 0);
  const [paid, left] = [tokens.slice(0, start), tokens.slice(isPlaced ? start : place)];
  const last = scanAmounts(paid, setting.held).at(-1);
  if (last === undefined || last.weak) return null;
  const after = peelDay(paid.slice(last.end), setting.today).rest;
  const isFor = /^(?:на|за)$/.test(after[0]?.key ?? "") && after.length < 4;
  if (!isFor && !after.every((token) => isOfAccount(token, setting))) return null;
  const [sum, other] = scanAmounts(left, setting.held);
  const next = left[sum?.end ?? 0];
  // `осталось 3 чашки`, `осталось 500 из 3000`.
  const isCounted = next?.kind === "word" && !/^(?:на|в|у|с)$/.test(next.key) && !isOfAccount(next, setting);
  if (sum === undefined || other !== undefined || isCounted) return null;
  const text = joinTokens(paid);
  const run = cutRunOn(text, setting);
  return { parts: [...(run?.parts ?? [text]), joinTokens(left)], said: run?.said ?? {} };
}

/** `получил 120000 перевёл 20000 на вклад`: the verb begins a move that is whole without what stands before it. */
function cutMove(tokens: readonly Token[], setting: Setting): RunOn | null {
  const place = tokens.reduce((latest, { key }, index) => (isMovingWord(key) ? index : latest), 0);
  const [before, move] = [tokens.slice(0, place), tokens.slice(place)];
  const last = scanAmounts(before, setting.held).at(-1);
  // `100 евро перевёл на карту 11700` is one move.
  if (last === undefined || last.weak || last.end !== before.length || last.start === 0) return null;
  const read = readTransfer({ tokens: move, tag: null, around: {} }, setting);
  if (read?.type !== "transfer" || read.arrival !== undefined || read.arrivesIn !== undefined) return null;
  const text = joinTokens(before);
  const run = cutRunOn(text, setting);
  return { parts: [...(run?.parts ?? [text]), joinTokens(move)], said: run?.said ?? {} };
}

function inOrder(tokens: readonly Token[]): readonly Token[] {
  return [...tokens].sort((one, other) => one.index - other.index);
}

/**
 * `такси 700 5.11 обед 900 6.11`: right after a price such a number is a day. Two of them are needed, because one is
 * read as a day anyway.
 */
function markDates(tokens: readonly Token[]): readonly Token[] {
  const isDate = (token: Token, index: number) => {
    const previous = tokens[index - 1];
    const follows = index === 0 || /^\d+$/.test(previous?.key ?? "") || currencyWord(previous) !== null;
    return follows && /^\d\.(?:0[1-9]|1[0-2])$/.test(token.key) && currencyWord(tokens[index + 1]) === null;
  };
  if (tokens.filter(isDate).length < 2) return tokens;
  return tokens.map((token, index) => (isDate(token, index) ? { ...token, key: `0${token.key}` } : token));
}

type Days = {
  /** Tokens of the days that belong to one part each, by its number. */
  readonly own: ReadonlyMap<number, readonly Token[]>;
  /** One day is said for the whole run. */
  readonly shared: boolean;
};

/**
 * Which part each day belongs to. Every day stands before its part, `вчера обед 900 сегодня такси 700`, or every one
 * after it, `обед 900 вчера такси 700 сегодня`. In `обед 900 вчера такси 700` it may be either, so nothing is cut.
 */
function placeDays(
  typed: readonly Token[],
  rest: readonly Token[],
  amounts: readonly Candidate[],
  setting: Setting,
): Days | null {
  const days = daysIn(typed, rest, setting);
  if (days === null) return null;
  const slots = days.map(([first]) => {
    return amounts.filter((item) => (rest[item.end - 1]?.index ?? 0) < (first?.index ?? 0)).length;
  });
  const isOpening = (token: Token) => FILLERS.has(token.key) || isSpendingVerb(token.key);
  const [opening] = days;
  const leads = rest.every((token) => token.index > (opening?.[0]?.index ?? 0) || isOpening(token));
  if (days.length === 0) return { own: new Map(), shared: false };
  if (days.length === 1 && (slots[0] === amounts.length || (slots[0] === 0 && !leads))) {
    return { own: new Map(), shared: true };
  }
  const before = leads && slots.every((slot, index) => slot < amounts.length && slot !== slots[index - 1]);
  const after = days.length === amounts.length && slots.every((slot, index) => slot === index + 1);
  if (!before && !after) return null;
  return { own: new Map(days.map((day, index) => [(slots[index] ?? 0) - (before ? 0 : 1), day])), shared: false };
}

/** The tokens of every day said. Null when two of them stand side by side: `обед 900 вчера сегодня такси 700`. */
function daysIn(
  typed: readonly Token[],
  rest: readonly Token[],
  setting: Setting,
): readonly (readonly Token[])[] | null {
  const left = new Set(rest.map((token) => token.index));
  const groups: Token[][] = [];
  for (const [index, token] of typed.entries()) {
    if (left.has(token.index)) continue;
    const previous = typed[index - 1];
    if (previous === undefined || left.has(previous.index)) groups.push([]);
    groups.at(-1)?.push(token);
  }
  const days = groups.filter(
    (group) => peelDay([...group, companion], setting.today, hasCoins(setting.bareCurrency)).said !== null,
  );
  const isTwo = (group: readonly Token[]) => {
    const exact = group.flatMap((_, index) => dayAt(group, index, setting.today)?.said ?? []);
    return exact.filter((said) => said.type === "exact").length > 1;
  };
  return days.some(isTwo) ? null : days;
}

/** `2 кофе и 3 булки` has none, however many numbers it has. */
export function pricesIn(tokens: readonly Token[], setting: Setting): readonly Candidate[] {
  return scanAmounts(tokens, setting.held).filter((item) => !item.weak && !isCount(tokens, item));
}

/** `2` in `кофе 350 2 булки 240`, in `купил 2 кофе 700` and in `в кафе 2 кофе 360`. */
function isCount(tokens: readonly Token[], item: Candidate): boolean {
  if (startsWithCount(tokens, item) || countsMany(tokens, item)) return true;
  const [previous, next] = [tokens[item.start - 1], tokens[item.end]];
  const opens = previous === undefined || previous.kind !== "word" || isSpendingVerb(previous.key);
  return opens && item.currency === null && sizeOf(item) < 10 && next?.kind === "word" && !PREPOSITIONS.has(next.key);
}

type Parts = readonly (readonly Token[])[];

function endingWithAmounts(tokens: readonly Token[], amounts: readonly Candidate[], setting: Setting): Parts | null {
  // Two numbers side by side, `бензин 95 7200`, are left to the reader of the entry.
  const ends = amounts.filter((item, index) => amounts[index + 1]?.start !== item.end).map((item) => item.end);
  const tail = tokens.slice(ends.at(-1));
  const paidWith = tail.length > 0 && accountSaid(tail, setting) !== null;
  if (tail.length > 0 && !paidWith && !(tail[0]?.key === "(" && tail.at(-1)?.key === ")")) return null;
  // `кофе 350 картой обед 700 налом`: each account belongs to the price before it, unless they come first.
  const leads = leadingAccount(tokens, setting) !== null;
  const cuts = ends.map((end) => end + (leads ? 0 : (leadingAccount(tokens.slice(end), setting)?.end ?? 0)));
  return cuts.map((end, index) => tokens.slice(cuts[index - 1] ?? 0, index === ends.length - 1 ? undefined : end));
}

function startingWithAmounts(tokens: readonly Token[], amounts: readonly Candidate[]): Parts | null {
  const starts = amounts.map((item) => item.start);
  if (tokens.slice(0, starts[0]).some((token) => !isSpendingVerb(token.key) && !FILLERS.has(token.key))) return null;
  return starts.map((start, index) => tokens.slice(index === 0 ? 0 : start, starts[index + 1]));
}

type Item = {
  readonly size: number;
  /** In the money prices are bare in, so that it compares with them. */
  readonly isUsual: boolean;
  /** `sure` with a currency, with cents or as a large number in words, `marked` after `за`. */
  readonly price: "sure" | "marked" | "bare";
  /** What the dictionary makes of the words. `short` is a name of two letters, which could be a unit: `дм 800`. */
  readonly name: "account" | "known" | "plain" | "short";
  /** The preposition it begins with. */
  readonly lead: string;
  /** `в аптеке 800`: a place, which begins a purchase as well as its name does. */
  readonly isPlace: boolean;
  /** `предоплата 5000`: it may be a part of the price beside it. */
  readonly isPart: boolean;
  /** It says what was done: `заплатил за квартиру 45000`. */
  readonly acts: boolean;
};

function areItems(parts: Parts, setting: Setting): boolean {
  const items = parts.flatMap((part) => itemOf(part, setting) ?? []);
  if (parts.length < 2 || items.length < parts.length) return false;
  const has = (...names: readonly Item["name"][]) => items.some((item) => names.includes(item.name));
  // `карта 45000 наличные 12000` says what each of them holds, while `обед 500 нал 700 карта` is one bill.
  if (has("account")) return !has("known", "plain", "short");
  if (has("short") && has("plain")) return false;
  // `потратил 250 на кофе 700 на такси`. A verb of its own begins a new entry whatever follows it, and the first
  // entry may begin with anything: `в магазине 1240 такси 540`.
  const alike = items.every((item) => item.lead === items[0]?.lead);
  const opens = (item: Item, index: number) => index === 0 || item.acts || item.isPlace || item.lead === "";
  return (alike || items.every(opens)) && arePrices(items, setting);
}

/**
 * Prices of known things may differ more than a price and a number that only looks like one. One known thing tells
 * that the others are bought too: `хлеб 65 молоко 98 пакет 8`. A currency or `за` tells a price as well:
 * `магазин 3400 кофе за 250`.
 */
function arePrices(items: readonly Item[], setting: Setting): boolean {
  const unsure = items.filter((item) => item.price !== "sure");
  const coins = hasCoins(setting.bareCurrency);
  const isKnownList = items.some((item) => item.name === "known") && !items.some((item) => item.isPart);
  const high = Math.max(...items.filter((item) => item.isUsual).map((item) => item.size));
  return unsure.every((item) => {
    const isWithin = (times: number) => high <= item.size * times;
    if (item.name === "known") return isWithin(20) || item.size >= (coins ? 10 : 50);
    if (coins) return isWithin(10);
    if (isKnownList) return item.size >= 5 && isWithin(20);
    return item.size >= 50 && (isWithin(10) || unsure.some((other) => other.price === "marked"));
  });
}
/** `телефон 45000 предоплата 5000`. */
const PART = /^(?:предоплат|аванс|рассроч|кредит|задат|депозит|взнос|плат[её]ж|гарант|скидк|сдач|долг)/;

/** A part read as a purchase. Null when it does not look like one. */
function itemOf(part: readonly Token[], setting: Setting): Item | null {
  const choice = chooseAmount(part, scanAmounts(part, setting.held));
  if (choice.type !== "amount" || choice.candidate.weak) return null;
  const { start, end, currency, inWords } = choice.candidate;
  // `такси до 25 школы 500`.
  if (/^(?:до|от|из|у|к|ко|с|со|после|около)$/.test(part[start - 1]?.key ?? "")) return null;
  if (currency === null && namesModel(part, start, sizeOf(choice.candidate), setting.bareCurrency)) return null;
  const words = part.filter((token, index) => token.kind === "word" && (index < start || index >= end));
  const said = words.filter((token) => !FILLERS.has(token.key) && !isSpendingVerb(token.key));
  const lead = PREPOSITIONS.has(said[0]?.key ?? "") ? (said[0]?.key ?? "") : "";
  const content = said.filter((token) => !PREPOSITIONS.has(token.key) && !CONJUNCTIONS.has(token.key));
  const acts = words.some(isAction);
  const size = sizeOf(choice.candidate);
  // `магазин 34.50` is written the way prices are.
  const exact = choice.candidate.value.scale === 2 && hasCoins(setting.bareCurrency);
  const sure = currency !== null || exact || (inWords && size >= 100);
  const item = {
    size,
    isUsual: currency === null || currency === setting.bareCurrency,
    price: sure ? "sure" : part[start - 1]?.key === "за" ? "marked" : "bare",
    lead,
    isPlace: /^во?$/.test(lead) && isPlaceForm(content[0]?.key ?? "") && PLACES.test(content[0]?.key ?? ""),
    isPart: content.some((token) => PART.test(token.key)),
    acts,
  } as const;
  // `снял 5000` names nothing and is whole.
  if ((acts || words.some(({ key }) => isMovingWord(key))) && isWholeMove(part, setting))
    return { ...item, name: "known", lead: "" };
  const [first] = content;
  if (first === undefined || !isLead(lead, first, acts)) return null;
  // `продал 2` is not a sale yet, and `картой 700 наличными` after `продукты 500` is not a purchase.
  if (content.every(({ key }) => INCOME_VERBS.has(key) || GIVING_VERBS.has(key))) return null;
  // `налом 700 картой`: both are accounts, so the cut is in the wrong place.
  if (content.every((token) => isPaidWith(token, setting))) return null;
  if (accountSaid(content, setting) !== null || isAnyAccount(joinTokens(content))) return { ...item, name: "account" };
  if (content.every((_, index) => accountAt(content, index, setting) !== null)) return null;
  if (content.some((token) => NOT_ITEMS.has(token.key) || LIST_OF_BALANCES.test(token.key))) return null;
  if (isKnown(part, content, setting)) return { ...item, name: "known" };
  if (content.length > 3 || content.some((token) => token.key.length < 2 || isLatin(token))) return null;
  return { ...item, name: content.some((token) => token.key.length === 2) ? "short" : "plain" };
}

/** Where people pay: `такси 540 в магазине 1240`, while `отель 12000 в Риме 3000` may be one stay. */
const PLACES = /^(?:магазин|супермаркет|аптек|кафе|ресторан|столов|пекарн|кофейн|бар|кино|рынк|лидл|макси)/;

/** `в магазине 3400`, `в аптеку 800`, `зашёл в магазин 3400`, while `в рассрочку 5000` says how it was paid. */
function isLead(lead: string, { key }: Token, acts: boolean): boolean {
  if (/^(?:на|за|)$/.test(lead)) return true;
  return /^во?$/.test(lead) && (acts || isPlaceForm(key) || thingsIn([key]).length > 0);
}

function isKnown(part: readonly Token[], content: readonly Token[], setting: Setting): boolean {
  return (
    thingsIn(content.map((token) => token.key)).length > 0 ||
    categoryOf(content, setting) !== null ||
    content.some((token) => noteOfVerb(token.key) !== null || INCOME_NOUNS.has(token.key)) ||
    kindOf(part).type !== "expense"
  );
}

/** `перевёл 5000 на наличные`, with nothing missing. */
function isWholeMove(part: readonly Token[], setting: Setting): boolean {
  return readTransfer({ tokens: part, tag: null, around: {} }, setting)?.type === "transfer";
}

function isAction({ key }: Token): boolean {
  return isSpendingVerb(key) || INCOME_VERBS.has(key) || GIVING_VERBS.has(key) || noteOfVerb(key) !== null;
}
