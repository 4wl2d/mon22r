import { minorExponent } from "@mon22r/domain";

import {
  currencyBeside,
  currencyIn,
  currencyOfCountry,
  hasCoins,
  looksLikeCurrency,
  priceLevel,
} from "./currencies.js";
import { add, compare, type Decimal, divide, multiply, roughly, smallWhole, toMinor, whole } from "./decimals.js";
import { isAccountWord } from "./forms.js";
import { isExactThing, isKnownThing, isWithoutPower } from "./goods.js";
import { isKnownBy, isModel, weighGroups } from "./numbered.js";
import { readNumber, THOUSAND_ROUBLES, type Written } from "./numbers.js";
import { followsPrevious, isLatin, THOUSANDS, type Token } from "./tokens.js";
import { CONJUNCTIONS, FILLERS, isPastVerb, isSpendingVerb, PREPOSITIONS, SENDING_WORDS, table } from "./words.js";

/**
 * Finding the amount among the numbers of a line.
 *
 * `scanAmounts` lists every number that could be money and `chooseAmount` picks one. The order of preference is
 * fixed and short, so the choice can always be explained:
 *   1. a number with a currency;
 *   2. a number after `за`, `=`, `-`, `:` or `итого` that ends its phrase;
 *   3. a leading number when the rest says what it was for (`350 на 2 кофе`), or when it is far larger than a
 *      trailing number that reads like a model (`90000 iphone 15`);
 *   4. the last number that does not count the word after it (`2 кофе 700`).
 * A number that says which thing it was (`бензин 95`), how many (`за 3`, `на 2`) or of what size is set aside first,
 * unless it is the only one. When none of these settles it, or two numbers may as well be one (`автобус 2 500`), the
 * line is unclear: a wrong amount is worse than a question.
 */

export type Candidate = {
  readonly start: number;
  readonly end: number;
  readonly value: Decimal;
  readonly currency: string | null;
  readonly sign: "+" | "-" | null;
  readonly inWords: boolean;
  /** `автобус 5`, `кофе-350`, `20x30`, `вместо 400`: money only when no other number is. */
  readonly weak: boolean;
  /** The currency cannot be told: `50 крон`, or two currencies in one sum. */
  readonly unknownCurrency: boolean;
  /** Two numbers as likely as one: `такси 500 600`, `автобус 2 500`. */
  readonly doubtful: boolean;
};

/** Currencies of the accounts, and the usual one where the caller knows it. */
type Money = { readonly held: ReadonlySet<string>; readonly usual: string | undefined };

export type Choice =
  | { readonly type: "amount"; readonly candidate: Candidate }
  | { readonly type: "none" }
  | { readonly type: "unclear"; readonly reason: "bad_amount" | "currency" | "several" };

/** Words that make the number before them a quantity. */
const MEASURES = new Set(
  "кг г гр грамм грамма граммов кило килограмма килограммов л литра литров мл миллилитров см мм км километра километров м метра метров гб мб тб gb mb tb kg g ml l km шт штук штуки пачки пачек пач бутылки бутылок бут банки банок порции порций упаковки упаковок уп упак размер размера раз раза чел человека человек персон персоны гостя гостей билета билетов места мест ночи ночей дня дней недели недель месяца месяцев мес года лет ч часа часов минуты минут мин суток поездки поездок % процента процентов вт ватт мг мп мбит гбит мегабит гигабит дюйм дюйма дюймов лист листа листов шагов ккал градусов м2 бонусов балла баллов".split(
    " ",
  ),
);
/** These agree only with 1, 21, 31: `1 месяц` is a term, while `интернет 3000 месяц` is a price. */
const SINGLE_MEASURES = new Set(
  "грамм килограмм литр километр метр штука штуку пачка пачку бутылка бутылку банка банку порция порцию упаковка упаковку человек билет ночь день неделя неделю месяц год час минута минуту сутки поездка поездку процент".split(
    " ",
  ),
);
/** The size of one thing rather than how many there are: `3 пива 0.5 л по 180`. Weighed goods have a price per kilo. */
const SMALL_UNITS = /^(?:г|гр|грамм(?:а|ов)?|мл|миллилитров)$/;
const LITRES = /^(?:л|литр(?:а|ов)?)$/;
/** Words that name something by the number after them, however long it is. */
const LABELS = new Set("№ n номер номера номером рейс".split(" "));
/** The same for short numbers only: `автобус 25`, while `размер 5000` is a price. */
const SHORT_LABELS = new Set(
  "х кв дом корпус подъезд этаж автобус трамвай троллейбус маршрутка маршрут размер серия сезон урок школа школу глава часть кабинет комната палата квартира офис группа вагон место ряд поезд заказ".split(
    " ",
  ),
);
/** The same for the smallest ones: `столик 5 ужин 3000`, `касса 3 продукты 1240`. */
const COUNTER_LABELS = new Set("столик касса терминал выпуск том версия".split(" "));
/** Of these, what has a price too: `автобус 60` is a fare unless something else is. */
const RIDES = new Set("автобус трамвай троллейбус маршрутка поезд заказ".split(" "));
/** Hundredths by their own name, with the currency when it is certain. */
const CENTS = table<string | null>({
  копейка: "RUB",
  копейку: "RUB",
  копейки: "RUB",
  копеек: "RUB",
  коп: "RUB",
  цент: null,
  цента: null,
  центов: null,
});
/** The number after these was not paid: `кофе за 350 вместо 400`, `кофе 350 сдача 150`, `ноут 98000 сэкономил 12000`. */
const NOT_PAID = new Set(
  "вместо было была был были раньше скидка сдача сдачи сдачу числе них включая просили экономия экономии сэкономил сэкономила сэкономили выгода бонусами баллами курсу".split(
    " ",
  ),
);
/** `200 сэкономила`, `12000 экономия`: said after the number, they tell the same. */
const SAVED_SO_MUCH = /^(?:сэконом|экономи|выгод)/;
/** `200 бонусами`, `700 оплатил баллами`: points were spent, not money. `бонусами 200` has the number after. */
export const POINTS = /^(?:бонус|балл)ами$/;
const EACH = /^(?:кажд(?:ый|ая|ое|ую|ые)|штука|шт)$/;
const PRICE_MARKS = new Set("за = - : итого всего оплате вышло получилось стало стала стал".split(" "));

export function scanAmounts(tokens: readonly Token[], held: ReadonlySet<string>, usual?: string): readonly Candidate[] {
  const money: Money = { held, usual };
  const found: Candidate[] = [];
  /** The number read last, money or not: `2 кофе по 350` multiplies by it. */
  let count: Candidate | null = null;
  for (let index = 0; index < tokens.length; ) {
    index = endOfOffer(tokens, index, usual) ?? index;
    const read = readExpression(tokens, index, money);
    if (read === null) {
      index += 1;
      continue;
    }
    index = read.end;
    const quantity = isQuantity(tokens, read);
    const total = quantity ? null : timesListed(tokens, count, read);
    if (total !== null && found.at(-1) === count) found.pop();
    if (count === null || !isSizeOfOne(tokens, count, read)) count = read;
    const last = found.at(-1);
    if (total !== null) found.push(total);
    else if (!quantity) found.push(read);
    else if (last !== undefined && !hasNumber(tokens, index)) found.splice(-1, 1, countAfter(tokens, last, read));
  }
  const inBrackets = asides(tokens, found);
  return found.map((item, index) => {
    const [previous, next] = [found[index - 1], found[index + 1]];
    // `обед 700 (суп 300)` cost 700, while in `обед (700)` the brackets mean nothing.
    const aside = inBrackets.has(item) && inBrackets.size < found.length;
    // `кофе 12 евор`, `обед 12 в евроо`: whatever it is, it is not the usual currency.
    const named = tokens[item.end]?.key === "в" && endsPhrase(tokens, item.end + 2) ? item.end + 1 : item.end;
    if (next === undefined && item.currency === null && isMistypedCurrency(tokens[named])) {
      return { ...item, unknownCurrency: true };
    }
    if (isSizeWithLetter(tokens, item, next)) return { ...item, currency: null, weak: true };
    if (isPartOf(tokens, item, next)) {
      // `еда: осталось 500 из 30 000` and `лимит 500 из 3000` are not payments.
      const paid = tokens.slice(0, item.start).some((token) => IN_PARTS.test(token.key));
      return { ...item, currency: item.currency ?? next.currency, doubtful: item.doubtful || !paid };
    }
    if (previous !== undefined && isPriceOfProduct(tokens, previous, item)) return { ...item, doubtful: true };
    const total = previous !== undefined && isPartOf(tokens, previous, item);
    const described = describesNext(tokens, item, next) || describesFirst(tokens, item, found);
    const each = isPriceOfOne(tokens, item, next);
    const left = previous !== undefined && isLeft(tokens, item);
    return aside || total || described || each || left ? { ...item, weak: true } : item;
  });
}

function hasNumber(tokens: readonly Token[], from: number): boolean {
  return tokens.slice(from).some((token) => token.kind === "number");
}

/** `хлеб 90 осталось 5000`, `кофе 350 осталось на карте 45000`, `такси 700, 45000 осталось`: not what was paid. */
function isLeft(tokens: readonly Token[], { start, end }: Candidate): boolean {
  if (LEFT.test(tokens[end]?.key ?? "") && !hasNumber(tokens, end)) return true;
  const said = tokens.slice(Math.max(0, start - 4), start).map((token) => token.key);
  const at = said.findIndex((key) => LEFT.test(key));
  return at !== -1 && /^(?:(?:(?:на|в|у) \S+|еще|только|всего|теперь|:|-)(?: |$))*$/.test(said.slice(at + 1).join(" "));
}
export const LEFT = /^(?:остал(?:ось|ся|ась|ись)|остат(?:ок|ки))$/;

const IN_PARTS =
  /^(?:предоплат|аванс|задат|депозит|рассроч|взнос|внес|плат[еи]|(?:о|за|вы)плат|кредит|долг|отда|верну)/;

/** `предоплата 5000 из 20000`: the first number was paid, the second is all there is to pay. */
function isPartOf(tokens: readonly Token[], part: Candidate, total: Candidate | undefined): total is Candidate {
  if (total === undefined || total.start !== part.end + 1 || tokens[part.end]?.key !== "из") return false;
  return compare(part.value, total.value) < 0;
}

function isMistypedCurrency(token: Token | undefined): boolean {
  return looksLikeCurrency(token) && !isKnownThing(token?.key ?? "");
}

/** `кроссовки 42р 9000`: the letter stands for the size, not for roubles. */
function isSizeWithLetter(tokens: readonly Token[], item: Candidate, next: Candidate | undefined): boolean {
  if (next === undefined || next.start !== item.end || next.currency !== null) return false;
  const lettered = tokens[item.end - 1]?.key === "р" && item.end === item.start + 2;
  return lettered && compare(item.value, whole(70)) < 0 && isTimesLarger(next, item, 10);
}

/** Numbers in brackets, in quotes, and after `включая`, `из них`: they only add to what the price says. */
function asides(tokens: readonly Token[], found: readonly Candidate[]): ReadonlySet<Candidate> {
  const inside = new Set<number>();
  let open = false;
  for (const [index, token] of tokens.entries()) {
    // `книга "1984" 900`, while `монитор 27" 25000` has only inches.
    const quote: boolean = token.key === '"' && (open || token.spaced);
    if (/^(?:включая|них|которых|числе)$/.test(token.key)) open = true;
    else if (/^[()«»]$/.test(token.key) || quote) open = quote ? !open : token.key === "(" || token.key === "«";
    else if (open) inside.add(index);
  }
  return new Set(found.filter((item) => inside.has(item.start)));
}

/** `фильм 1917 450`, `монитор 4к 35000`: a year or a resolution before the price. */
function describesNext(tokens: readonly Token[], item: Candidate, next: Candidate | undefined): boolean {
  // `4к монитор 35000`.
  const screen = /^(?:монитор|телевизор|телек|видео|экран|камер|проектор)/.test(tokens[item.end]?.key ?? "");
  if (screen && tokens[item.end - 1]?.key === THOUSANDS && next !== undefined) return true;
  if (next === undefined || item.currency !== null) return false;
  // `бензин 95 по 190`.
  if (tokens[item.end]?.key === "по" && next.start === item.end + 1) {
    return isModel(tokens, item.start, roughly(item.value));
  }
  if (next.start !== item.end) return false;
  if (isKnownBy(tokens, item.start, roughly(item.value)) || isProduct(tokens, item)) return true;
  if (isVolume(tokens, item)) return true;
  if (next.currency !== null) return false;
  const last = tokens[item.end - 1];
  if (item.end === item.start + 1) return /^(?:19\d\d|20(?!00)\d\d)$/.test(last?.key ?? "");
  return (last?.key === THOUSANDS || last?.key === "к") && compare(next.value, item.value) > 0;
}

/** `500 бензин 95`, `900 кроссовки 42`: the amount came first, so the last number tells which one. */
function describesFirst(tokens: readonly Token[], item: Candidate, found: readonly Candidate[]): boolean {
  const [first, second, third] = found;
  if (first === undefined || first.start > 0 || second !== item || third !== undefined) return false;
  if (item.currency !== null || item.end !== tokens.length || !isTimesLarger(first, item, 5)) return false;
  return isKnownBy(tokens, item.start, roughly(item.value));
}

/** `пиво 0.5`, `кола 0,33`: litres, while a price would be `0.50`. */
function isVolume(tokens: readonly Token[], { start, end }: Pick<Candidate, "start" | "end">): boolean {
  return end === start + 1 && /^0[.,](?:\d|33|75)$/.test(tokens[start]?.key ?? "");
}

/** `доска 2x50 900`: `250x2` alone is a price twice, and before a price it is a size. */
function isProduct(tokens: readonly Token[], item: Candidate): boolean {
  return tokens.slice(item.start, item.end).some((token) => token.key === "х" && !token.spaced);
}

/** `фото 3x4 300` is a size and its price, and `билеты 2x1 500` may be two for 1500 each. */
function isPriceOfProduct(tokens: readonly Token[], product: Candidate, item: Candidate): boolean {
  if (product.end !== item.start || !isProduct(tokens, product)) return false;
  return /^[1-9]$/.test(tokens[item.start - 1]?.key ?? "") && /^\d{3}$/.test(tokens[item.start]?.key ?? "");
}

/** `2 кофе`, `3 булки`: a small bare number before a word counts it where prices are never so low. */
export function countsThings(tokens: readonly Token[], item: Candidate): boolean {
  const next = tokens[item.end];
  if (item.currency !== null || item.inWords || item.start > 0 || compare(item.value, whole(10)) >= 0) return false;
  return next?.kind === "word" && !PREPOSITIONS.has(next.key) && !CONJUNCTIONS.has(next.key);
}

/** `2 кофе`, `3 пива`, `12 яиц`, `обед на 2`, `пиво 0.5`: how many or how much, where a price may be as low. */
export function tellsHowMany(tokens: readonly Token[], item: Candidate): boolean {
  if (item.currency !== null) return false;
  return isVolume(tokens, item) || (isFew(item) && isForPeople(tokens, item)) || startsWithCount(tokens, item);
}

/** `2 кофе 5.10`, `купил 2 кофе 5.10`, `картой 12 яиц 3.10`. */
export function startsWithCount(tokens: readonly Token[], item: Candidate): boolean {
  if (item.currency !== null || !opens(tokens, item)) return false;
  if (!isFew(item)) return isSmall(item) && countsNext(tokens, item);
  const next = tokens[item.end]?.key ?? "";
  // `5 обед` names the thing after its price, and `2 обеда` counts it.
  const counts = countsThings(tokens.slice(item.start), { ...item, start: 0, end: item.end - item.start });
  return counts && (!isExactThing(next) || /^(?:кофе|капучино|латте|какао|эспрессо)$/.test(next));
}

/** `купил 2 кофе`, `картой 2 кофе`, `в кафе 2 кофе`: no name of a thing stands before the number. */
function opens(tokens: readonly Token[], item: Candidate): boolean {
  return tokens.slice(0, item.start).every((token, index) => {
    if (token.kind === "mark" || isVerb(token) || FILLERS.has(token.key) || PREPOSITIONS.has(token.key)) return true;
    return PREPOSITIONS.has(tokens[index - 1]?.key ?? "") || isAccountWord(token.key) || /^нал/.test(token.key);
  });
}

/** The amount of an entry. `usual` is the currency it has when none is written. */
export function chooseAmount(tokens: readonly Token[], candidates: readonly Candidate[], usual?: string): Choice {
  const digits = candidates.filter((item) => !item.inWords || item.currency !== null);
  const usable = digits.length > 0 ? digits : candidates;
  const strong = usable.filter((item) => !item.weak);
  const pool = strong.length > 0 ? strong : usable;
  const named = pool.filter((item) => item.currency !== null);
  if (named.length === 0 && pool.some((item) => item.unknownCurrency)) return { type: "unclear", reason: "currency" };
  if (pool.length === 0) {
    return tokens.some(isBrokenNumber) || movesBanknote(tokens)
      ? { type: "unclear", reason: "bad_amount" }
      : { type: "none" };
  }
  // `50% от 2400` names the whole and leaves the sum to be counted.
  const share = tokens.some(
    (token, index) => /^(?:%|процент[а-я]*)$/.test(token.key) && tokens[index + 1]?.key === "от",
  );
  const coins = usual !== undefined && hasCoins(usual);
  const chosen = share ? null : settle(tokens, named.length > 0 ? named : pool, coins);
  if (!share && losesPrice(tokens, usable, chosen, usual)) return { type: "unclear", reason: "several" };
  if (chosen === null || chosen.doubtful || followsDigit(tokens, chosen, coins)) {
    return { type: "unclear", reason: "bad_amount" };
  }
  return { type: "amount", candidate: chosen };
}

/**
 * `шуруп 40 дрель 5000`, `хлеб 65 вчера молоко 98`: two prices, each with a name of its own. Taking one of them would
 * lose the other without a word.
 */
function losesPrice(
  tokens: readonly Token[],
  items: readonly Candidate[],
  chosen: Candidate | null,
  usual: string | undefined,
): boolean {
  if (chosen !== null && items.some((item) => isPaidToo(tokens, item, chosen))) return true;
  if (chosen === null) {
    // `мангал 3400 с углями 1200` is one purchase and `900 доска 2x50` has one price.
    const isOwn = (item: Candidate) => !item.weak && !/^со?$/.test(tokens[item.end]?.key ?? "");
    const isNamed = tokens.slice(0, items[0]?.start).some(isName);
    const own = items.filter(isOwn);
    return isNamed && own.some((item, index) => isNamedBetween(tokens, item, own[index + 1], usual));
  }
  // `телефон 45000, скидка 5000, итого 40000` tells what was paid, and `1400 динар обед 12` begins with it.
  if (chosen.weak || leads(tokens, chosen) || SUMS_UP.has(tokens[chosen.start - 1]?.key ?? "")) return false;
  return items.some((item) => {
    const [first, second] = item.start < chosen.start ? [item, chosen] : [chosen, item];
    if (item === chosen || !isNamedBetween(tokens, first, second, usual)) return false;
    return looksLikePrice(tokens, item, chosen, usual);
  });
}

/** `обед 12 евро и 1400 динар`: paid in both, while `обед 12 евро, 1400 динар` may be one sum said twice. */
function isPaidToo(tokens: readonly Token[], item: Candidate, chosen: Candidate): boolean {
  if (item.currency === null || chosen.currency === null || item.currency === chosen.currency) return false;
  const [first, second] = item.start < chosen.start ? [item, chosen] : [chosen, item];
  return second.start === first.end + 1 && tokens[first.end]?.key === "и";
}

const SUMS_UP = new Set("= итого всего оплате вышло получилось скидкой".split(" "));

/** Whether something besides `это`, `вышло`, `на` is said between two numbers, and the first of them does not count it. */
function isNamedBetween(
  tokens: readonly Token[],
  first: Candidate,
  second: Candidate | undefined,
  usual: string | undefined,
): boolean {
  if (second === undefined || (countsWord(tokens, first) && isCountFor(tokens, first, second, usual))) return false;
  return tokens.slice(first.end, second.start).some(isName);
}

function isName({ kind, key }: Token): boolean {
  if (kind !== "word" || isSpendingVerb(key) || SAYS_SAME.has(key)) return false;
  return !PREPOSITIONS.has(key) && !CONJUNCTIONS.has(key) && !FILLERS.has(key);
}
const SAYS_SAME = new Set("это или вместе того тоже получилось".split(" "));

/** A number after a name that is large enough to be a price beside the chosen one, and says nothing else. */
function looksLikePrice(
  tokens: readonly Token[],
  item: Candidate,
  chosen: Candidate,
  usual: string | undefined,
): boolean {
  const before = tokens[item.start - 1];
  // `картой 2 кофе 5.10`.
  if (before === undefined || !isName(before) || isLatin(before) || tellsHowMany(tokens, item)) return false;
  if (item.weak) {
    const isRoute = tokens.slice(item.end, chosen.start).some((token) => FARE.test(token.key));
    return isFare(tokens, item, usual) && !isRoute;
  }
  if (item.currency === null && isKnownBy(tokens, item.start, roughly(item.value))) return false;
  const isLarger = compare(item.value, chosen.value) > 0;
  return isLarger || compare(item.value, whole(10)) >= 0 || (hasCoins(usual) && !isTimesLarger(chosen, item, 10));
}

/** `автобус 60`, `поезд 900`: a number too large for a route or a train in dinars, and any at all in euros. */
export function isFare(tokens: readonly Token[], item: Candidate, usual: string | undefined): boolean {
  if (item.currency !== null || !RIDES.has(tokens[item.start - 1]?.key ?? "")) return false;
  return roughly(item.value) >= SMALLEST_FARE * priceLevel(usual);
}
const SMALLEST_FARE = 20;
/** `автобус 25 билет 90`, `поезд 45 место 12 билет 5000`: here the first number is the route. */
export const FARE = /^(?:билет|проезд|место|вагон)/;

/** `букет 25 роз`, `сет 32 ролла`, `абонемент 12 занятий`: by its form the next word is what the number counts. */
function countsWord(tokens: readonly Token[], item: Candidate): boolean {
  const next = tokens[item.end];
  if (item.currency !== null || item.value.scale > 0 || next?.kind !== "word") return false;
  if (isExactThing(next.key) || !isName(next)) return false;
  const [units, isTeen] = [item.value.units % 10n, (item.value.units / 10n) % 10n === 1n];
  if (isTeen || units === 0n || units > 4n) return /[бвгджзйклмнпрстфхцчшщ]$/.test(next.key);
  return units === 1n || /(?:[аяыи]|[ыи]х)$/.test(next.key);
}

/** `уроков`, `ножей`, `занятий`, and of the words that may as well be one thing what is often sold by number. */
const SURELY_COUNTED = new RegExp(
  "^(?:[а-я]{3,}(?:[оеё]в|[её]й)|[а-я]+(?:ен|ан|ят)ий|[а-я]*[ыи]х|яиц|роз|пар|книг|игр|карт|ламп|груш|пицц|конфет" +
    "|котлет|сигарет|капсул|гвоздик|салфеток|таблеток|бутылок|батареек|перчаток)$",
);

/**
 * Whether the number can count the word after it beside this price: `сет 32 ролла 1200`. In `суп 250 соус 30` and
 * `пластырь 45 бинт 90` it is a price as well, because so many things would cost far more.
 */
function isCountFor(tokens: readonly Token[], count: Candidate, price: Candidate, usual: string | undefined): boolean {
  const key = tokens[count.end]?.key ?? "";
  const cost = roughly(price.value) / priceLevel(price.currency ?? usual);
  const times = cost / roughly(count.value);
  if (times < 1 || SURELY_COUNTED.test(key)) return times >= 1;
  // `пластырь 5 бинт 9` in euros.
  if (usual !== undefined && hasCoins(usual) && !/[аяыи]$/.test(key)) return false;
  return times >= 10;
}

/** `курс 10 уроков`, `экскурсия 2 взрослых`, `букет 25 роз`: nothing in such a form is bought alone. */
export function countsMany(tokens: readonly Token[], item: Candidate): boolean {
  return countsWord(tokens, item) && SURELY_COUNTED.test(tokens[item.end]?.key ?? "");
}

/** `снял десятку`, `перекинул пятёрку на карту`: ten what is for the person to say, and nothing was bought. */
function movesBanknote(tokens: readonly Token[]): boolean {
  const moves = tokens.some((token) => SENDING_WORDS.has(token.key) || /^(?:сн[яи]|положи|перекину)/.test(token.key));
  return moves && tokens.some((token) => /^(?:пятер|десят|двадцат|тридцат)ку$/.test(token.key));
}

/** `кофе 3 50`, `кофе три пятьдесят`, `обед 12 90 евро`: 350 in one country, 3.50 in another, and never just 50. */
function followsDigit(tokens: readonly Token[], chosen: Candidate, coins: boolean): boolean {
  const { start, value, currency, inWords } = chosen;
  const before = readNumber(tokens, start - 1);
  const most = whole((currency === null ? coins : hasCoins(currency)) ? 100 : 10);
  if (before === null || before.end !== start || before.value.scale > 0 || compare(before.value, most) >= 0)
    return false;
  if (value.scale > 0 || compare(value, whole(10)) < 0 || compare(value, whole(100)) >= 0) return false;
  // `кофе 2 50 евро` too, while `кофе 2 50 рублей` can only be two for 50. Aloud it is 250.
  if (currency !== null && !hasCoins(currency)) return inWords;
  // `туфли 38 60`, `коврик 60х90 15`.
  const isSize = isKnownBy(tokens, start - 1, roughly(before.value)) || tokens[start - 2]?.key === "х";
  if (currency !== null) {
    return !isSize && !isLatin(tokens[start - 2]) && !isLabelled(tokens, start - 1, before.value);
  }
  if (isSize && compare(before.value, whole(10)) >= 0) return false;
  // `автобус 5 90` is a route and a fare where nobody pays 5.90.
  return coins || !isLabelled(tokens, start - 1, before.value);
}

/** Minor units in the amount's own currency, or in `bareCurrency` when none is written. Null when they are not exact. */
export function minorOf(value: Decimal, currency: string | null, bareCurrency: string | undefined): number | null {
  const code = currency ?? bareCurrency;
  return toMinor(value, code === undefined ? 2 : minorExponent(code));
}

function settle(tokens: readonly Token[], pool: readonly Candidate[], coins: boolean): Candidate | null {
  const priced = pool.filter((item, index) => !isPricedCount(tokens, item, pool[index + 1]));
  const largest = priced
    .filter((item) => !countsNext(tokens, item))
    .reduce<Candidate | null>((best, item) => (best === null || isTimesLarger(item, best, 1) ? item : best), null);
  const counts = priced.filter((item) => largest !== null && isCountOf(tokens, item, largest));
  // Where things cost less than ten, `салфетки 100 за 2` and `билеты 120 за 3` look alike.
  if (coins && counts.some((item) => !isForPeople(tokens, item))) return null;
  const chosen = pick(
    tokens,
    priced.filter((item) => !counts.includes(item)),
  );
  if (chosen === null || largest === null) return chosen;
  return isOutweighed(tokens, chosen, largest) || isCheaperAfter(tokens, chosen, priced) ? null : chosen;
}

/** `2 за 900 футболки`: two of them cost 900. */
function isPricedCount(tokens: readonly Token[], item: Candidate, next: Candidate | undefined): boolean {
  if (next === undefined || tokens[item.end]?.key !== "за" || !isSmall(item)) return false;
  return next.start === item.end + 1 && compare(next.value, item.value) > 0;
}

/** `билеты 3600 за 3`, `ужин 4500 на 2`: the price is there already, and this tells for how many. */
function isCountOf(tokens: readonly Token[], item: Candidate, price: Candidate): boolean {
  if (isFew(item) && isForPeople(tokens, item)) return compare(price.value, item.value) > 0;
  if (!/^(?:за|на)$/.test(tokens[item.start - 1]?.key ?? "") || !endsPhrase(tokens, item.end)) return false;
  return isSmall(item) && price.start < item.start && isTimesLarger(price, item, 10);
}

/** `ужин 45 на 3`, `обед на 2 18.10`. */
function isForPeople(tokens: readonly Token[], { start, end }: Candidate): boolean {
  return tokens[start - 1]?.key === "на" && (endsPhrase(tokens, end) || tokens[end]?.kind === "number");
}

/** `продукты 23.40 за 5.11`, `пицца 24 за 3`: a day, a number of them or another price. */
function isCheaperAfter(tokens: readonly Token[], item: Candidate, pool: readonly Candidate[]): boolean {
  if (tokens[item.start - 1]?.key !== "за" || item.currency !== null) return false;
  return pool.some((other) => other.end === item.start - 1 && compare(other.value, item.value) > 0);
}

/** A bare whole number below ten. */
export function isFew(item: Candidate): boolean {
  return isSmall(item) && compare(item.value, whole(10)) < 0;
}

function isSmall(item: Candidate): boolean {
  return item.currency === null && item.value.scale === 0 && compare(item.value, whole(100)) < 0;
}

/** `1000 мелочей`, `100 салфеток`: the word after it is what the number counts. */
function countsNext(tokens: readonly Token[], item: Candidate): boolean {
  return /(?:[а-я]{2}(?:ей|ов|ев|ек|ок)|^яиц)$/.test(tokens[item.end]?.key ?? "");
}

/** `пицца 900, 2`, `такси 700 - 50`: a number next to a far larger one is not the price just because it comes last. */
function isOutweighed(tokens: readonly Token[], chosen: Candidate, largest: Candidate): boolean {
  if (chosen.currency !== null || compare(largest.value, chosen.value) <= 0) return false;
  if (tokens[chosen.start - 1]?.key === "-" && largest.end === chosen.start - 1) return true;
  if (!isSmall(chosen) || isLatin(tokens[largest.start - 1])) return false;
  return compare(largest.value, whole(100)) >= 0 && isTimesLarger(largest, chosen, 10);
}

function pick(tokens: readonly Token[], pool: readonly Candidate[]): Candidate | null {
  const [first] = pool;
  const last = pool.at(-1);
  if (first === undefined || last === undefined || pool.length === 1) return first ?? null;
  const priced = pool.filter((item) => isPriced(tokens, item) || isReduced(tokens, item, pool)).at(-1);
  if (priced !== undefined) return priced;
  if (leads(tokens, first) && (saysWhatFor(tokens, first, pool) || dwarfs(tokens, first, last))) return first;
  const standing = pool.filter((item) => endsPhrase(tokens, item.end) || tokens[item.end]?.kind === "number").at(-1);
  if (standing === undefined) {
    // `350 кофе 2 булки`: both count something, so only a plain difference in size settles it.
    const largest = pool.reduce((best, item) => (compare(item.value, best.value) > 0 ? item : best));
    return pool.every((item) => item === largest || isTimesLarger(largest, item, 10)) ? largest : null;
  }
  const neighbour = pool.find((item) => item.end === standing.start);
  const sideBySide = neighbour !== undefined && neighbour.currency === null && standing.currency === null;
  if (sideBySide && !isTimesLarger(standing, neighbour, 10) && !isLatin(tokens[neighbour.start - 1])) return null;
  // `мангал 3400 с углями 1200`: two prices of one order, and nothing says which was paid.
  return pool.some((item) => item !== standing && item !== neighbour && isRival(tokens, item, standing))
    ? null
    : standing;
}

function isRival(tokens: readonly Token[], item: Candidate, chosen: Candidate): boolean {
  if (item.currency !== chosen.currency || isLatin(tokens[item.start - 1])) return false;
  // `1000 мелочей 450`, `100 листов бумаги 700`: the number counts the word after it.
  if (item.start === 0 && countsNext(tokens, item)) return false;
  const [low, high] = compare(item.value, chosen.value) < 0 ? [item, chosen] : [chosen, item];
  // A small number may be a size or a model, a large one is a price until something says otherwise.
  return compare(low.value, whole(100)) >= 0 || (compare(low.value, whole(50)) >= 0 && !isTimesLarger(high, low, 10));
}

function isPriced(tokens: readonly Token[], item: Candidate): boolean {
  if (!endsPhrase(tokens, item.end)) return false;
  return item.sign !== null || PRICE_MARKS.has(tokens[item.start - 1]?.key ?? "");
}

/** `куртка 12000 со скидкой 9000` cost 9000, while `такси 700 со скидкой 200` does not say what was paid. */
function isReduced(tokens: readonly Token[], item: Candidate, pool: readonly Candidate[]): boolean {
  return tokens[item.start - 1]?.key === "скидкой" && !pool.some((other) => isTimesLarger(other, item, 2));
}

/** Nothing but a verb stands before it: `350 на кофе`, `потратил 350 на кофе`. */
function leads(tokens: readonly Token[], item: Candidate): boolean {
  return tokens.slice(0, item.start).every((token) => token.kind === "mark" || isSpendingVerb(token.key));
}

function saysWhatFor(tokens: readonly Token[], item: Candidate, pool: readonly Candidate[]): boolean {
  if (!/^(?:на|за)$/.test(tokens[item.end]?.key ?? "")) return false;
  const target = pool.find((other) => other.start === item.end + 1);
  if (target !== undefined && endsPhrase(tokens, target.end)) return false;
  return pool.every((other) => compare(item.value, other.value) >= 0);
}

function dwarfs(tokens: readonly Token[], first: Candidate, last: Candidate): boolean {
  if (last.end !== tokens.length || last.start === first.end) return false;
  const before = tokens[last.start - 1];
  const modelLike = isLatin(before) || /^(?:на|в)$/.test(before?.key ?? "");
  return isTimesLarger(first, last, modelLike ? 10 : 100);
}

function isTimesLarger(larger: Candidate, smaller: Candidate, times: number): boolean {
  return compare(larger.value, multiply(smaller.value, whole(times))) >= 0;
}

/** Nothing after the number is what it counts. */
function endsPhrase(tokens: readonly Token[], end: number): boolean {
  const next = tokens[end];
  if (next === undefined || next.kind === "emoji") return true;
  if (next.kind === "mark") return next.key !== "/";
  return next.kind === "word" && (PREPOSITIONS.has(next.key) || CONJUNCTIONS.has(next.key) || isSpendingVerb(next.key));
}

/** A number with its sign and currency, and the arithmetic it starts: `1200+340`, `3 x 450`, `3 по 450`. */
function readExpression(tokens: readonly Token[], start: number, money: Money): Candidate | null {
  const signed = readSign(tokens, start);
  const begin = signed?.end ?? start;
  const first = readTerm(tokens, begin, money);
  if (first === null) return null;
  let sum: Decimal | null = null;
  let product = first.value;
  let last: Term = first;
  let end = first.end;
  let size = false;
  let doubtful = first.doubtful;
  const currencies = new Set([first.currency]);
  for (;;) {
    const operator = operatorAt(tokens, end);
    // `обед 1200 минус скидка 200`.
    const named = operator === "-" && /^скидк[аиу]$/.test(tokens[end + 1]?.key ?? "") ? 1 : 0;
    const next = operator === null ? null : readTerm(tokens, end + 1 + named, money);
    if (operator === null || next === null) break;
    // `200 евро по 117` tells the rate, and in `бензин 95 по 190` nothing is counted.
    const isFirst = end === first.end;
    if (tokens[end]?.key === "по" && last.currency !== null) break;
    if (tokens[end]?.key === "по" && isFirst && !canCount(tokens, begin, end, first.value)) break;
    if (operator === "+" || operator === "-") {
      sum = sum === null ? product : add(sum, product);
      product = operator === "+" ? next.value : multiply(next.value, whole(-1));
    } else {
      size ||=
        operator === "x" &&
        tokens[end]?.spaced === false &&
        !isCountAndPrice(product, next.value, hasCoins(money.usual));
      product = multiply(product, next.value);
    }
    currencies.add(next.currency);
    doubtful ||= next.doubtful;
    last = next;
    end = next.end;
  }
  currencies.delete(null);
  const value = sum === null ? product : add(sum, product);
  const [currency] = currencies;
  return {
    start,
    end: skipResult(tokens, end, value, money),
    value,
    currency: currency === undefined || currency === "unknown" || currencies.size > 1 ? null : currency,
    sign: signed?.sign ?? null,
    inWords: first.inWords && last.inWords,
    weak: size || isLabelled(tokens, start, value) || isSaved(tokens, end),
    unknownCurrency: currencies.has("unknown") || currencies.size > 1,
    doubtful,
  };
}

/** `250x2` and `2х90` are prices of two, while `20x30`, `9x13` and `3x2.5` are sizes. */
function isCountAndPrice(one: Decimal, other: Decimal, coins: boolean): boolean {
  const [low, high] = compare(one, other) < 0 ? [one, other] : [other, one];
  if (low.scale > 0 || compare(low, whole(10)) >= 0) return false;
  if (high.scale === 2) return true;
  // More than five of a thing are rare, and `6х40` is a bolt.
  const few = compare(low, whole(5)) <= 0;
  return compare(high, whole(coins && few ? 10 : few ? 20 : 70)) >= 0;
}

type Term = {
  readonly value: Decimal;
  readonly end: number;
  readonly currency: string | null;
  readonly inWords: boolean;
  readonly doubtful: boolean;
};

function readTerm(tokens: readonly Token[], start: number, money: Money): Term | null {
  const prefix = readPrefix(tokens, start, money.held);
  const read = readNumber(tokens, prefix?.end ?? start);
  if (read === null) return null;
  const times = prefix === null ? endOfTimes(tokens, read) : null;
  if (times !== null) return { ...read, end: times, currency: null, doubtful: false };
  const written = spokenCents(tokens, prefix?.end ?? start, read) ?? readShare(tokens, read);
  if (isPartOfName(tokens, start, written.end)) return null;
  const suffix = readSuffix(tokens, written.end, money.held);
  const named = [prefix, suffix].flatMap((item) => (item === null ? [] : [item.code]));
  // `5 т.р.` names the currency with the thousands.
  const abbreviation = [tokens[written.end - 1], tokens[written.end - 2]].some(
    (token) => token !== undefined && THOUSAND_ROUBLES.has(token.key),
  );
  const currency = new Set(named).size > 1 ? "unknown" : (named[0] ?? (abbreviation ? "RUB" : null));
  const number = prefix === null ? withoutHead(tokens, start, written, currency ?? money.usual) : written;
  if (number === written.head) return { ...number, currency: null, doubtful: false };
  const term = { ...number, end: suffix?.end ?? number.end, currency, doubtful: number.doubtful === true };
  const whole = withCents(tokens, term);
  return suffix === null ? whole : { ...whole, ...readShare(tokens, whole) };
}

/** `такси 2 р. по 500`: twice, not two roubles. */
function endOfTimes(tokens: readonly Token[], { value, end }: Written): number | null {
  if (tokens[end]?.key !== "р" || compare(value, whole(10)) >= 0) return null;
  const by = tokens[end + 1]?.key === "." ? end + 2 : end + 1;
  return tokens[by]?.key === "по" && tokens[by + 1]?.kind === "number" ? by : null;
}

/** The number of a thing before its price, or the hour before it: 15 of `айфон 15 900 евро`, `семь` of `в семь триста`. */
function withoutHead(tokens: readonly Token[], start: number, written: Written, currency: string | undefined): Written {
  const { head, end } = written;
  if (head === undefined) return written;
  if (isHourSaid(tokens, start, head)) return head;
  const rest = readNumber(tokens, head.end);
  if (rest === null) return written;
  if (isPerhapsHour(tokens, start, head, rest)) return { ...written, doubtful: true };
  const [first, second, joined] = [head.value, rest.value, written.value].map(roughly);
  const said = { start, end, first: first ?? 0, rest: second ?? 0, joined: joined ?? 0, currency };
  const verdict = weighGroups(tokens, said);
  return verdict === "one" ? written : verdict === "two" ? head : { ...written, doubtful: true };
}

/** What people do at an hour, and what comes to a sum. */
const AT_AN_HOUR = /^(?:обед|ужин|завтрак|ланч|такси|метро|автобус|электричк|поезд|кофе|кафе$|бар$|кино|сеанс|концерт)/;
const COMES_TO =
  /^(?:обо[шй]|выш|выл|стал|встал|уло|влож|оцен|ушл|чек|счет|штраф|взнос|долг|преми|зарплат|зп$|сумм|аренд|подар|бюджет|залог|аванс|депозит|кредит|донат|ремонт|починк|налог|пен[ия]|пошлин|комисси|платеж|покупк|доход|выруч|выигр|доплат|бонус|влет|подписк|курс)/;

/**
 * `такси в семь триста`, `обед в 7 350`, while `обошлось в семь триста` tells the price. In digits a price is written
 * the same way, so only the words tell an hour: `подарок в 5 500` is one number.
 */
function isHourSaid(tokens: readonly Token[], start: number, { value, inWords }: Written): boolean {
  if (tokens[start - 1]?.key !== "в" || compare(value, whole(24)) > 0) return false;
  // Not an hour, but as far from the price: `шампунь 2 в 1 450`.
  if (tokens[start - 2]?.kind === "number") return true;
  const before = tokens.slice(Math.max(0, start - 5), start - 1);
  if (before.some((token) => COMES_TO.test(token.key))) return false;
  return inWords || before.some((token) => AT_AN_HOUR.test(token.key));
}

/** `стрижка в 5 500`, `в 7 350`: at five for 500, or for 5500. */
function isPerhapsHour(tokens: readonly Token[], start: number, { value, inWords }: Written, rest: Written): boolean {
  if (inWords || tokens[start - 1]?.key !== "в" || compare(value, whole(24)) > 0) return false;
  if (compare(rest.value, whole(100)) < 0) return false;
  return !tokens.slice(Math.max(0, start - 5), rest.end + 3).some((token) => COMES_TO.test(token.key));
}

/**
 * `два пятьдесят евро` is 2.50 and `двенадцать девяносто евро` 12.90, when the currency has cents. `в семь двадцать
 * евро` is an hour and a price, `бензин девяносто пять пятьдесят евро` an octane and a price.
 */
function spokenCents(tokens: readonly Token[], start: number, units: Written): Written | null {
  if (!units.inWords || units.head !== undefined || units.value.scale > 0) return null;
  if (isHourSaid(tokens, start, units) || isKnownBy(tokens, start, roughly(units.value))) return null;
  // `двенадцать ноль пять евро`.
  const isFew = tokens[units.end]?.key === "ноль";
  const cents = readNumber(tokens, units.end + (isFew ? 1 : 0));
  if (cents === null || !cents.inWords || isTwoDigits(cents.value) === isFew) return null;
  const word = currencyBeside(tokens[cents.end], { side: "after" }, new Set());
  if (word === null || word === "unknown" || !hasCoins(word.code)) return null;
  return { value: add(units.value, multiply(cents.value, HUNDREDTH)), end: cents.end, inWords: true };
}

function isTwoDigits(value: Decimal): boolean {
  return value.scale === 0 && compare(value, whole(10)) >= 0 && compare(value, whole(100)) < 0;
}

type Unit = { readonly code: string; readonly end: number };

/** `12 евро`, `50 белорусских рублей`, `12 в евро`. */
function readSuffix(tokens: readonly Token[], start: number, held: ReadonlySet<string>): Unit | null {
  if (!followsPrevious(tokens, start)) return null;
  const country = currencyOfCountry(tokens[start], tokens[start + 1]);
  if (country !== null) return { code: country, end: start + 2 };
  const word = currencyBeside(tokens[start], placeAfter(tokens, start), held);
  if (word === null) {
    // `обед 12 в евро`, while in `кофе 3 в евро 5` it goes with the second number.
    const inside = currencyIn(tokens, start, held);
    return inside === null || tokens[inside.end]?.kind === "number" ? null : inside;
  }
  const [code, next] = [word === "unknown" ? word : word.code, tokens[start + 1]];
  // `350 руб.`, `15 фунтов стерлингов`, `20 долларов США`.
  const more = (next?.key === "." && !next.spaced) || /^(?:стерлинг|сша$)/.test(next?.key ?? "") ? 1 : 0;
  return { code, end: start + 1 + more };
}

function placeAfter(tokens: readonly Token[], at: number) {
  return { side: "after", count: tokens[at - 1], next: tokens[at + 1] } as const;
}

const SPLITS = /^(?:по|раз)?дел(?:им|или|ил[аи]?|ю|ить)$/;

/**
 * `1200/2`, `2400 : 2`, `2400 делим на 2` is a share of a bill. One that does not divide evenly is left for the person
 * to round.
 */
function readShare<T extends { readonly value: Decimal; readonly end: number }>(
  tokens: readonly Token[],
  sum: T,
): T | (T & { readonly doubtful: true }) {
  const [mark, next] = [tokens[sum.end], tokens[sum.end + 1]];
  const said = SPLITS.test(mark?.key ?? "") && next?.key === "на";
  const divides = said || mark?.key === "/" || (mark?.key === ":" && mark.spaced === next?.spaced);
  if (!divides || compare(sum.value, whole(100)) < 0) return sum;
  const by = readNumber(tokens, sum.end + (said ? 2 : 1));
  const people = by === null ? null : smallWhole(by.value);
  if (by === null || people === null || people < 2 || people > 19) return sum;
  const share = divide(sum.value, BigInt(people));
  if (share !== null) return { ...sum, value: share, end: by.end };
  return mark?.key === "/" ? sum : { ...sum, end: by.end, doubtful: true };
}

/** `5 евро 20 центов`, `пять евро двадцать` and `5 евро 20` are 5.20, and `50 копеек` is half a rouble. */
function withCents(tokens: readonly Token[], term: Term): Term {
  const own = CENTS[tokens[term.end]?.key ?? ""];
  if (own !== undefined && term.currency === null) {
    return { ...term, value: multiply(term.value, HUNDREDTH), end: term.end + 1, currency: own ?? "unknown" };
  }
  const digits = tokens[term.end]?.kind === "number";
  const count = readNumber(tokens, term.end);
  if (term.value.scale > 0 || count === null || count.value.scale > 0 || compare(count.value, whole(100)) >= 0) {
    return term;
  }
  const cents = CENTS[tokens[count.end]?.key ?? ""];
  const value = add(term.value, multiply(count.value, HUNDREDTH));
  if (cents !== undefined) return { ...term, value, end: count.end + 1, currency: term.currency ?? cents };
  if (term.currency === null || !hasCoins(term.currency) || !isCentsHere(tokens, count.end)) return term;
  const bare = digits ? /^\d\d$/.test(tokens[term.end]?.key ?? "") : isTwoDigits(count.value);
  if (bare) return { ...term, value, end: count.end };
  // `кофе 2 евро 5`: five cents, fifty, or five coffees.
  return count.end === tokens.length ? { ...term, doubtful: true } : term;
}
const HUNDREDTH: Decimal = { units: 1n, scale: 2 };

/** Whether what follows leaves the number to the amount: `2 евро 50 кофе`, but not `12 евро 20 минут` or `20 конфет`. */
function isCentsHere(tokens: readonly Token[], end: number): boolean {
  const next = tokens[end];
  if (endsPhrase(tokens, end)) return true;
  if (next?.kind !== "word" || next.key === "х" || MEASURES.has(next.key) || SINGLE_MEASURES.has(next.key))
    return false;
  if (isExactThing(next.key)) return true;
  return !isLatin(next) && !/(?:[бвгджзклмнпрстфхцчшщ]|ей)$/.test(next.key);
}

function readPrefix(tokens: readonly Token[], start: number, held: ReadonlySet<string>): Unit | null {
  // `обед в евро 12`.
  const inside = currencyIn(tokens, start, held);
  if (inside !== null && tokens[inside.end]?.kind === "number") return inside;
  if (tokens[start + 1]?.kind !== "number" || tokens[start]?.key === "р" || !followsPrevious(tokens, start + 1)) {
    return null;
  }
  // `на евро 5000` names an account, not the currency of the number.
  if (tokens[start]?.kind === "word" && PREPOSITIONS.has(tokens[start - 1]?.key ?? "")) return null;
  const word = currencyBeside(tokens[start], { side: "before" }, held);
  return word === null ? null : { code: word === "unknown" ? word : word.code, end: start + 1 };
}

function readSign(tokens: readonly Token[], start: number): { readonly sign: "+" | "-"; readonly end: number } | null {
  const token = tokens[start];
  const next = tokens[start + 1];
  if (token === undefined || next === undefined) return null;
  if (token.key === "минус") return { sign: "-", end: start + 1 };
  // `яндекс плюс 299` is a name with a price.
  if (token.key === "плюс" && tokens[start - 1]?.kind !== "word") return { sign: "+", end: start + 1 };
  if ((token.key === "+" || token.key === "-") && token.spaced && !next.spaced)
    return { sign: token.key, end: start + 1 };
  return null;
}

function operatorAt(tokens: readonly Token[], index: number): "+" | "-" | "*" | "x" | null {
  const token = tokens[index];
  if (token === undefined) return null;
  if (token.key === "+" || token.key === "плюс") return "+";
  // A dash may stand for anything, and the word for one thing only: `такси 700 минус 200`.
  if (token.key === "минус") return "-";
  if (token.key === "*" || token.key === "×" || token.key === "по") return "*";
  return token.key === "х" ? "x" : null;
}

/** `1200+340=1540`: the written result goes with the sum it repeats. */
function skipResult(tokens: readonly Token[], end: number, value: Decimal, money: Money): number {
  if (tokens[end]?.key !== "=") return end;
  const result = readTerm(tokens, end + 1, money);
  return result !== null && compare(result.value, value) === 0 ? result.end : end;
}

/** The longest name between a count and its price: `2 билета в кино на вечер по 600`. */
const LONGEST_COUNTED = 5;
const THOUSANDTH: Decimal = { units: 1n, scale: 3 };
const PER_KILO = /^(?:кг|кило|килограмм|л|литр)$/;

/** `2 кофе по 350`, `3 билета в кино по 350` and `2 шт. x 350`: the price times the count, which stays in the note. */
function timesCount(tokens: readonly Token[], count: Candidate, price: Candidate): Candidate | null {
  const by = price.start - 1;
  if (!/^(?:по|х|\*|×)$/.test(tokens[by]?.key ?? "") || by - count.end > LONGEST_COUNTED * 2) return null;
  if (count.currency !== null || compare(count.value, whole(1000)) >= 0) return null;
  // `автобус 25 по 90`, while `автобус 2 билета по 90` counts them.
  const isName = count.weak || isModel(tokens, count.start, roughly(count.value));
  if (isName && !isQuantity(tokens, count)) return null;
  const words = tokens.slice(count.end, by).filter((_, index) => !isBesideCount(tokens, count.end + index, by));
  if (words.length > LONGEST_COUNTED || words.some((token) => token.kind !== "word")) return null;
  // `с 2 друзьями по 600`, `2 раза в неделю по 1500`.
  const isRate = words.some((token, index) => token.key === "в" && PERIOD.test(words[index + 1]?.key ?? ""));
  if (isRate || /^со?$/.test(tokens[count.start - 1]?.key ?? "")) return null;
  const perKilo = tokens[price.end]?.key === "за" && PER_KILO.test(tokens[price.end + 1]?.key ?? "");
  const times = { ...price, start: by, end: price.end + (perKilo ? 2 : 0), value: multiply(count.value, price.value) };
  const unit = tokens[count.end]?.key ?? "";
  if (SMALL_UNITS.test(unit) && perKilo) return { ...times, value: multiply(times.value, THOUSANDTH) };
  // `сыр 500 г по 1200`, `пиво 0.5 по 180`: for a kilo, or for one such pack.
  const isBottle = !/^(?:кг|кило)/.test(unit) && isVolume(tokens, count);
  const isPack = SMALL_UNITS.test(unit) || isBottle || (LITRES.test(unit) && count.value.scale > 0);
  // `2 чая и кофе по 200`, `2 чая и 1 кофе по 200`: three things.
  const isMore = words.some((token) => token.key === "и") || tokens[count.start - 1]?.key === "и";
  if (isPack || isMore) return { ...times, doubtful: true };
  return words.length === 0 ? null : times;
}
const PERIOD = /^(?:день|неделю|месяц|год)$/;

/** Between a count and its price only words matter: not the full stop of `3 шт. по 180`, the last comma or a size. */
function isBesideCount(tokens: readonly Token[], index: number, by: number): boolean {
  const [token, next] = [tokens[index], tokens[index + 1]?.key ?? ""];
  if (token?.kind === "mark") return token.key === "." ? !token.spaced : index === by - 1 && /^[,:)-]$/.test(token.key);
  if (token?.kind !== "number") return false;
  return SIZE_UNITS.test(next) || isVolume(tokens, { start: index, end: index + 1 });
}
const SIZE_UNITS = /^(?:к?г|гр|м?л|грамм(?:а|ов)?|литр(?:а|ов)?|килограмм(?:а|ов)?|миллилитров)$/;

/** `3 пива 0.5 л`, `2 пачки масла 200 г`: the size of each of the things counted before it. */
function isSizeOfOne(tokens: readonly Token[], count: Candidate, item: Candidate): boolean {
  if (!SIZE_UNITS.test(tokens[item.end]?.key ?? "") && !isVolume(tokens, item)) return false;
  const [previous, unit] = [tokens[count.start - 1], tokens[count.end]?.key ?? ""];
  const opens = previous === undefined || previous.kind === "mark" || isSpendingVerb(previous.key);
  return !SIZE_UNITS.test(unit) && isFew(count) && (opens || isQuantity(tokens, count));
}

/**
 * Where the price of one ends: `по 220`, `220 за кг`, `1200/кг`, with the unit when it is said. Null for a price that
 * may as well be of everything.
 */
export function endOfUnitPrice(tokens: readonly Token[], { start, end }: Pick<Candidate, "start" | "end">) {
  if (/^(?:за|\/)$/.test(tokens[end]?.key ?? "") && PER_UNIT.test(tokens[end + 1]?.key ?? "")) return end + 2;
  return tokens[start - 1]?.key === "по" ? end : null;
}
const PER_UNIT = /^(?:кг|кило|килограмм|л|литр|м|метр|шт|штук[ау]|пачку|упаковку|бутылку)$/;

/** `помидоры по 220, взяла 2 кг`, `сыр 1200 за кг, 300 г`, `пиво по 180 4 шт`: the count comes after the price of one. */
function countAfter(tokens: readonly Token[], price: Candidate, count: Candidate): Candidate {
  const end = endOfUnitPrice(tokens, price);
  const unit = tokens[count.end]?.key ?? "";
  if (isRepeated(tokens, price, count)) return { ...price, value: multiply(price.value, count.value) };
  if (end === null || !tokens.slice(end, count.start).every((token) => token.kind === "mark" || isVerb(token)))
    return price;
  const perUnit = end > price.end ? (tokens[end - 1]?.key ?? "") : "";
  if (SMALL_UNITS.test(unit)) {
    // `рыба по 1200, 800 г`: for a kilo, or for one such piece.
    if (!PER_KILO.test(perUnit)) return { ...price, doubtful: true };
    return { ...price, end, value: multiply(multiply(price.value, count.value), THOUSANDTH) };
  }
  if (!SOLD_BY.test(unit) || (perUnit !== "" && !isSameUnit(perUnit, unit)) || tokens[count.end + 1]?.key === "в")
    return price;
  return { ...price, end, value: multiply(price.value, count.value) };
}
/** `проезд 60 два раза`, `кофе 300 дважды`, while `таблетки 500 2 раза в день` tells how to take them. */
function isRepeated(tokens: readonly Token[], price: Candidate, count: Candidate): boolean {
  const isTwice = /^(?:два|три)жды$/.test(tokens[count.start]?.key ?? "");
  const end = isTwice ? count.end : count.end + 1;
  if (!isTwice && !/^раза?$/.test(tokens[count.end]?.key ?? "")) return false;
  return tokens.slice(price.end, count.start).every(({ kind }) => kind === "mark") && tokens[end]?.key !== "в";
}
/** `кг` and `кило`, `л` and `литр`, `штуку` and `штуки`. */
function isSameUnit(one: string, other: string): boolean {
  return one.slice(0, 2) === other.slice(0, 2) || (PER_KILO.test(one) && one[0] === other[0]);
}
const SOLD_BY = /^(?:кг|кило|килограмм|л$|литр|шт|пач|бут|бан[ок]|порци|упак|уп$|билет|раза?$|ч$|час)/;

/**
 * `бензин по 190, залил на 5000`, `сыр 1200 за кг, взяла на 480`: the first number is the price of a litre or a kilo,
 * the second one was paid.
 */
function isPriceOfOne(tokens: readonly Token[], item: Candidate, next: Candidate | undefined): boolean {
  const end = next === undefined ? null : endOfUnitPrice(tokens, item);
  if (next === undefined || end === null) return false;
  const between = tokens.slice(end, next.start).filter((token) => token.kind === "word");
  // `билеты по 600 на 3`.
  const isPaid = between.some(isVerb) && !isSmall(next);
  if (compare(next.value, item.value) <= 0 && !isPaid) return false;
  return between.every(({ key }) => {
    return isVerb({ key }) || PRICE_MARKS.has(key) || key === "на" || MEASURES.has(key) || SINGLE_MEASURES.has(key);
  });
}

function isVerb({ key }: Pick<Token, "key">): boolean {
  return isSpendingVerb(key) || isPastVerb(key);
}

/** Whether the number right before `по` counts: not the octane of `бензин 95 по 190` or the volume of `пиво 0.5 по 180`. */
function canCount(tokens: readonly Token[], start: number, end: number, value: Decimal): boolean {
  if (isVolume(tokens, { start, end }) || isModel(tokens, start, roughly(value))) return false;
  const previous = tokens[start - 1];
  return !isLabelled(tokens, start, value) || RIDES.has(previous?.key ?? "");
}

/** `шампунь 1+1 400`, `носки 2 + 1 за 900`, `паста 1+1=2 400`: the name of an offer in a shop is no price. */
function endOfOffer(tokens: readonly Token[], start: number, usual: string | undefined): number | null {
  const [count, plus, one, equals, both] = tokens.slice(start, start + 5);
  if (!/^[1-9]$/.test(count?.key ?? "") || plus?.key !== "+" || one?.key !== "1") return null;
  const isSummed = equals?.key === "=" && both?.key === `${Number(count?.key) + 1}`;
  const end = start + (isSummed ? 5 : 3);
  const price = /^(?:за|по)$/.test(tokens[end]?.key ?? "") ? end + 1 : end;
  if (tokens[price]?.spaced !== false && readNumber(tokens, price) !== null) return end;
  // `шампунь 1+1 и паста 400`: nothing costs two dinars.
  const isGlued = !plus.spaced && !one.spaced;
  return isGlued && !isSummed && usual !== undefined && !hasCoins(usual) ? end : null;
}

/** The price times what was counted or listed before it. */
function timesListed(tokens: readonly Token[], count: Candidate | null, price: Candidate): Candidate | null {
  if (count === null) return timesPair(tokens, price);
  return timesCount(tokens, count, price) ?? timesEach(tokens, count, price);
}

/** `Пете и Маше по 2000`, `хлеб, молоко и сыр по 300`: the price of each of the things listed before it. */
function timesPair(tokens: readonly Token[], price: Candidate): Candidate | null {
  const by = price.start - 1;
  if (tokens[by]?.key !== "по") return null;
  const said = tokens.slice(0, by).filter((token) => !isSpendingVerb(token.key));
  const isListed = said.every((token, index) => {
    if (token.kind === "word" && !CONJUNCTIONS.has(token.key)) return index % 2 === 0 || said.length > 3;
    return token.key === "и" || token.key === ",";
  });
  const marks = said.filter((token) => token.key === "и" || token.key === ",").length;
  const last = said.at(-2)?.key === "и";
  if (!last || !isListed || (marks > 1 && said.length !== marks * 2 + 1)) return null;
  return { ...price, start: by, value: multiply(price.value, whole(marks + 1)) };
}

/** `3 билета 1200 каждый`, `2 кг яблок 150 за кг`, `сыр 2 кг, 1200/кг`. */
function timesEach(tokens: readonly Token[], count: Candidate, price: Candidate): Candidate | null {
  const comma = tokens[price.start - 1]?.key === "," ? 1 : 0;
  const between = tokens.slice(count.end, price.start - comma);
  if (between.length === 0 || between.length > 5 || between.some((token) => token.kind !== "word")) return null;
  const lead = /^(?:за|\/)$/.test(tokens[price.end]?.key ?? "") ? 1 : 0;
  const unit = tokens[price.end + lead]?.key ?? "";
  const measure = between[0]?.key ?? "";
  // `сыр 300 г 1200 за кг`.
  if (count.currency === null && lead === 1 && SMALL_UNITS.test(measure) && PER_KILO.test(unit)) {
    return { ...price, end: price.end + 2, value: multiply(multiply(count.value, price.value), THOUSANDTH) };
  }
  if (count.currency !== null || compare(count.value, whole(100)) >= 0) return null;
  // `2 штуки каждая 250`.
  const isBefore = between.length > 1 && comma === 0 && /^кажд(?:ый|ая|ое|ую)$/.test(between.at(-1)?.key ?? "");
  if (isBefore) return { ...price, start: price.start - 1, value: multiply(count.value, price.value) };
  const sameMeasure = lead === 1 && MEASURES.has(measure) && isSameUnit(unit, measure);
  if (!EACH.test(unit) && !(lead === 1 && unit === "штуку") && !sameMeasure) return null;
  return { ...price, end: price.end + lead + 1, value: multiply(count.value, price.value) };
}

function isSaved(tokens: readonly Token[], end: number): boolean {
  return SAVED_SO_MUCH.test(tokens[end]?.key ?? "") && !hasNumber(tokens, end);
}

function isInPoints(tokens: readonly Token[], end: number): boolean {
  const place = tokens.findIndex((token, index) => index >= end && token.key !== "," && !isVerb(token));
  return POINTS.test(tokens[place]?.key ?? "") && tokens[place + 1]?.kind !== "number";
}

function isQuantity(tokens: readonly Token[], item: Candidate): boolean {
  const next = tokens[item.end];
  if (isInPoints(tokens, item.end)) return true;
  if (item.currency !== null || item.unknownCurrency) return false;
  // `два кофе`: a small number in words is money only with a currency or thousands.
  if (item.inWords && compare(item.value, whole(10)) < 0) return true;
  if (next === undefined) return false;
  // `налог за 2025 год 12000`.
  if (/^(?:19|20)\d\d$/.test(tokens[item.start]?.key ?? "") && /^г(?:од|ода|оду)?$/.test(next.key)) return true;
  // `обед 650 вт обед 700`: a price and a Tuesday, while `чайник 2000 вт 3500` has its watts.
  if (next.key === "вт" && isWithoutPower(tokens[item.start - 1]?.key ?? "")) return false;
  if (MEASURES.has(next.key)) return true;
  return (
    SINGLE_MEASURES.has(next.key) &&
    item.value.scale === 0 &&
    item.value.units % 10n === 1n &&
    item.value.units % 100n !== 11n
  );
}

/** `covid-19`, `15pro`, `350/400`: the digits belong to a longer word. */
function isPartOfName(tokens: readonly Token[], start: number, end: number): boolean {
  const next = tokens[end];
  const previous = tokens[start - 1];
  if (next?.key === "/" && tokens[end + 1]?.kind === "number") return true;
  if (previous?.key === "/" && tokens[start - 2]?.kind === "number") return true;
  // In `10 тыс.на ремонт` the dot ends the number.
  if (next !== undefined && !next.spaced && tokens[end - 1]?.key !== ".") {
    const known = MEASURES.has(next.key) || currencyBeside(next, placeAfter(tokens, end), new Set()) !== null;
    if (next.kind === "word" && !known && !/^(?:х|[а-я-]{3,})$/.test(next.key)) return true;
  }
  if (tokens[start]?.spaced !== false || previous === undefined) return false;
  return previous.key === "/" || (previous.key === "-" && !previous.spaced && isLatin(tokens[start - 2]));
}

function isLabelled(tokens: readonly Token[], start: number, value: Decimal): boolean {
  const previous = tokens[start - 1];
  if (previous === undefined) return false;
  if (LABELS.has(previous.key) || NOT_PAID.has(previous.key)) return true;
  // `заказ 12345 на 2300`, while `заказ 5000` tells a price.
  if (previous.key === "заказ" && value.units % 10n !== 0n && compare(value, whole(10_000)) > 0) return true;
  if (SHORT_LABELS.has(previous.key)) return compare(value, whole(1000)) < 0;
  if (COUNTER_LABELS.has(previous.key)) return compare(value, whole(20)) < 0;
  return (
    previous.key === "-" && !previous.spaced && tokens[start]?.spaced === false && tokens[start - 2]?.kind === "word"
  );
}

/** `1.2.3`, `100-200`: a number was meant, but not one that can be read. */
function isBrokenNumber(token: Token): boolean {
  return token.kind === "number" && !token.fixed && /^(?:\d+(?:[.,]\d+){2,}|\d{3,}-\d+|\d+-\d{3,})$/.test(token.key);
}
