import { guessCategory } from "../guess.js";
import type { UnclearPhrase } from "../intents.js";
import { currencyCalled, currencyIn, currencyOfCountry, currencyWord, hasCoins } from "./currencies.js";
import {
  companion,
  dayAt,
  isPast,
  monthOf,
  monthSaidIn,
  partsOf,
  pastDay,
  peelDay,
  type SaidDay,
  shift,
  spanOf,
} from "./dates.js";
import { inMonth, ORDERS, paidFrom, type Surroundings, wholeAccount } from "./entries.js";
import { isPersonDoing, isPersonFrom, isPlaceForm, stemOf } from "./forms.js";
import { isKnownThing, thingsIn } from "./goods.js";
import { once } from "./once.js";
import { findPeriod } from "./periods.js";
import { readQuestion } from "./questions.js";
import { isUnreal } from "./refusals.js";
import { type AccountHit, anyCard, categoryOf, isBankName, isByMeans, type Setting } from "./setting.js";
import { shapeOf } from "./shapes.js";
import { arrangementOf, peelAsOf, readSchedule } from "./standing.js";
import { joinTokens, type Token, tagOf, tokenize, without } from "./tokens.js";
import { readTransfer } from "./transfers.js";
import {
  CONJUNCTIONS,
  FILLERS,
  GIVING_VERBS,
  INCOME_VERBS,
  isSpendingVerb,
  MONEY,
  PREPOSITIONS,
  SENDING_WORDS,
  SPENDING_NOUNS,
  TO_ME,
  wordSet,
} from "./words.js";

/**
 * What a message says once about several entries. It stands above them (`вчера:`, `наличными`), begins a line or a
 * part of it (`вчера кофе 350, булка 120, сегодня такси 900`), or ends the list (`всё картой`). One rule covers all
 * of these places: what was said holds until something of the same sort is said again.
 */

/** What holds at some place of a message. */
export type Held = {
  readonly now: Surroundings;
  /** Said before the day. A new day ends only what was said under the day before it. */
  readonly above: Surroundings;
};

export function hold(held: Held, said: Surroundings): Held {
  // `#отпуск` ends `еда:`, and an account that is there ends one that is not.
  const over = {
    ...(said.categoryId === undefined ? {} : { categoryName: undefined }),
    ...(said.categoryName === undefined ? {} : { categoryId: undefined }),
    ...(said.account === undefined ? {} : { accountName: undefined }),
    ...(said.accountName === undefined ? {} : { account: undefined }),
    ...said,
  };
  if (!isDated(said)) return { ...held, now: { ...held.now, ...over } };
  const above = isDated(held.now) ? held.above : held.now;
  return { now: { ...above, ...over }, above };
}

/** The same for what an entry begins with. */
export function holdLead(held: Held, { said, time }: Lead, setting: Setting): Held {
  const { refused, month } = held.now;
  const next = hold(held, { ...said, ...dayInMonth(time, month, setting) });
  // `5 числа аренда 45000` under `надо заплатить:` is not paid either.
  const isOver = "refused" in said || isPast(time, setting.today);
  if (refused === undefined || refused === "future_date" || isOver) return next;
  return { ...next, now: { ...next.now, refused } };
}

/** `5-го` under `октябрь:`, for the entries after it as well. */
function dayInMonth(time: SaidDay | null, month: Surroundings["month"], setting: Setting): Surroundings {
  const isBare = time?.type === "calendar" && time.month === undefined;
  return isBare && month !== undefined ? { ...dayPart(inMonth(time, month), setting), month } : {};
}

/** A day that is ahead is a day too: the entries under it are refused until another one is said. */
function isDated(said: Surroundings): boolean {
  return said.day !== undefined || said.refused !== undefined || said.month !== undefined;
}

const LIST_OF_LIMITS = /^(?:лимит|бюджет)ы?$/;
export const LIST_OF_BALANCES = /^(?:балансы?|остат(?:ок|ки))$/;
/** `Доходы:` above a list. The lines may still say something else themselves. */
const LIST_OF_INCOME = /^(?:доходы?|приход|поступления)$/;
const LIST_OF_SPENDING = /^(?:расходы?|траты?|покупки)$/;
/** `мне вернули:`, `возвраты:`. */
const LIST_OF_RETURNS = /^(?:вернул[аи]?|возврат(?:ы|или)?|рефанд)$/;
const BORROWED = /^занял[аи]?$/;
/** `взял в долг:`, `одолжил у:`, while `дал в долг:` and `одолжил:` went out. */
const TAKEN_IN_DEBT =
  /^(?:взял[аи]? (?:в долг|взаймы)|(?:в долг|взаймы) взял[аи]?|(?:взял|одолжил)[аи]? у)(?<rest> |$)/;
const TO_BE_PAID = /^(?:(?:счета? )?к (?:оплате|уплате)|(?:неоплаченные|неоплаченный) сч[её]та?|на очереди)$/;
const DEBT = /^долги?$/;
/** Before the name of such a list: `мои лимиты`, `поставь лимиты`, `начальный баланс`. */
const OPENS_LIST =
  /^(?:(?:по|у)став(?:ь|ить)|установи(?:ть)?|задай|нов(?:ый|ые)|мо[ий]|наши?|(?:начальн|стартов)(?:ый|ые))$/;
/** They only say that a list follows: `расходы вчера`, `вчера весь день`, `это было вчера`. */
const SAYS_LIST = wordSet("покупки покупка весь целый день это был была было были все мои наши");
/** Above a list they say that nothing of it was spent: `планы:`, `долги:`. */
const NOT_SPENT = wordSet("долги вишлист хотелки");
const DENIES = wordSet("не нет ничего");
/** Above a list these are where it was bought: `Лидл`, `Чек Лидл`, `Поездка в Будву`. */
const TITLES = /^(?:чек|магазин|рынок|аптека|поездка|закупка|закупки|отпуск|командировка|путешествие)$/;
/** Kinds of purchases and not purchases: `Транспорт`, `Прочее`, unlike `Обед`, which may lack its price. */
const KINDS_OF_THINGS = wordSet(
  "продукты еда питание одежда обувь транспорт здоровье медицина красота развлечения быт дом хозтовары техника",
  "путешествия животные дети напитки прочее другое разное остальное",
);
const TRIPS = wordSet(
  "черногория сербия турция грузия армения казахстан россия германия италия испания франция греция болгария венгрия",
  "австрия хорватия албания македония словения кипр египет таиланд вьетнам бали дубай будва котор тиват подгорица",
  "белград стамбул анталья тбилиси батуми ереван алматы москва питер петербург сочи казань рим вена будапешт париж",
);
/** `Сходила в магазин`, `Купили в Лидле`, `зашла в Лидл`. */
const WENT_SHOPPING = /^(?:(?:с|за|по|при|вы)?(?:ходил|ш[её]?л|еха|езжа)|съезди|езди|забежа|заскочи|был)[а-яё]*$/;
/** What `такси` above `туда 700` and `обратно 800` was for. */
const WAY = /^(?:туда|обратно|назад|домой|(?:до|из|к|от|на|в) \S+)$/;
const SHOPS = wordSet(
  "лидл макси идеа дикси ашан вкусвилл спар меркатор карфур пятерочка магнит перекресток лента метро озон икеа леруа",
  "супермаркет гипермаркет вайлдберриз lidl maxi idea aldi tesco kaufland carrefour billa spar ozon ikea wildberries",
);
/** The same in any form: `в Лидле`, `в магазин`. */
const PLACES = new Set(["магазин", "рынок", "аптека", "идея", "идею", ...SHOPS].map(stemOf));
const TRIP_STEMS = new Set([...TRIPS].map(stemOf));

export function isShop(key: string): boolean {
  return PLACES.has(stemOf(key));
}

const FROM = /^(?:с|со|из|по)$/;
export const TOTALS = wordSet(
  "итого итог итоге всего сумма сумме сумму общая общий общем вышло получилось выходит вместе итоговая итоговый",
  // `к оплате 200` ends a receipt.
  "оплате total тотал ukupno укупно",
);
/** A price larger than any day of a month, so that `peelDay` takes the number before it for one: `15.3`. */
export const priceStandIn = { ...companion, text: "1000", key: "1000" };
const WRITTEN = /^\d{1,2}[./]\d{1,2}$/;

export function listOf(token: Token | undefined): Surroundings["sets"] {
  if (LIST_OF_LIMITS.test(token?.key ?? "")) return "limit";
  return LIST_OF_BALANCES.test(token?.key ?? "") ? "balance" : undefined;
}

/** A line that stands apart, so its only number may be a date: `11.11`, `ср 11.11`, `лидл 11.11`. */
type Apart = {
  readonly tokens: readonly Token[];
  readonly said: SaidDay | null;
  /** Without the day. */
  readonly rest: readonly Token[];
  /** The words that mean something besides the day. */
  readonly words: readonly Token[];
  readonly priced: boolean;
};

/** What `shapeOf` finds in a text. */
export const shapeIn = once(shapeOf);

const readApart = once((text: string, setting: Setting): Apart => {
  const tokens = tokenize(text).filter(({ kind }) => kind !== "emoji");
  const dated = peelDay([...tokens, priceStandIn], setting.today);
  const rest = dated.rest.filter((token) => token.index !== companion.index);
  const words = rest.filter((token) => !isIdle(token, setting));
  const { amount, paid } = shapeIn(text, setting);
  const date = paid.find((token) => WRITTEN.test(token.key) && !rest.some((other) => other.index === token.index));
  // `лидл 11.11` is a day where nothing costs eleven, and a price elsewhere.
  const isNamed = words.length > 0 || tokens.some((token) => isCharge(token.key));
  const isAmount = hasCoins(setting.bareCurrency) && isNamed && !date?.key.startsWith("0");
  // `октябрь 2025:` names a year.
  const isYear = tokens.length <= LONGEST_TITLE && saysYear(tokens, paid, text.endsWith(":") || words.length <= 2);
  const priced = !isYear && (date === undefined || isAmount || tokens.some(saysTotal));
  const said = date !== undefined && priced ? null : dated.said;
  return { tokens, said, rest, words, priced: amount !== null && priced };
});

/** Whether the only number is the year of a month, and nothing else is named. */
function saysYear(tokens: readonly Token[], paid: readonly Token[], isAlone: boolean): boolean {
  const [year, other] = tokens.filter((token) => token.kind === "number");
  const isOnly = other === undefined && paid.length === 1 && paid[0]?.index === year?.index;
  const place = tokens.findIndex((token) => token.kind === "number");
  return isAlone && isOnly && /^20\d{2}$/.test(year?.key ?? "") && monthOf(tokens[place - 1]?.key) !== null;
}

/** `списали 14.10`, `банк снял 1530`: what a purchase in other money came to. */
export function isCharge(key: string): boolean {
  return /^(?:списа|сня[лт]|взял)/.test(key);
}

/** `итого 720`, `= 720`. */
export function saysTotal({ key }: Token): boolean {
  return key === "=" || TOTALS.has(key);
}

/** A token that names nothing that could be bought. */
export function isIdle(token: Token, setting: Setting): boolean {
  if (token.kind !== "word" || FILLERS.has(token.key) || CONJUNCTIONS.has(token.key)) return true;
  if (isSpendingVerb(token.key) || SPENDING_NOUNS.has(token.key) || SAYS_LIST.has(token.key)) return true;
  // `7 ноября, суббота`.
  return dayAt([token], 0, setting.today) !== null;
}

/** Whether the line has a price and so is an entry. */
export function isPriced(text: string, setting: Setting): boolean {
  return readApart(text, setting).priced;
}

/** What the titles above a line have said. `isAny` when there is one at all. */
export type Titles = Pick<Surroundings, "month" | "categoryId"> & { readonly isAny?: boolean };

/**
 * What a line without a price says about the priced lines `below` it. A day, an account said as a means of paying
 * and anything before a colon are always a heading. A line with other words in it is one only over a list: `вчера в
 * макси` above two purchases says when, and above a single one it may be a purchase that lacks its price. Where a
 * category already stands `above` as a title, another one is a title over a single line too.
 */
export function headingOf(
  text: string,
  below: readonly string[],
  setting: Setting,
  above: Titles = {},
): Surroundings | null {
  const line = readApart(text, setting);
  if (line.priced || line.tokens.length === 0) return null;
  const titled = text.endsWith(":");
  const isAbove = titled || below.length > 0;
  const inside = isAbove ? currencyAbove(line, setting) : null;
  if (inside !== null) {
    const others = inside.rest === "" ? {} : headingOf(inside.rest, below, setting, above);
    // `отпуск в евро` above two prices says at least what they are in, while `обмен в евро` lacks its amount.
    const isLost = below.length < 2 || lacksPrice(line.words, below) || isMoving(line, setting);
    return others === null && isLost ? null : { ...others, currency: inside.code };
  }
  const place = placeAbove(line, below, setting);
  if (place !== null) return headingOf(place, below, setting, above);
  const list = headingOfList(line, isAbove, setting);
  if (list !== null) return list;
  const stretch = line.said === null ? stretchIn(line.rest, setting) : null;
  const rest = stretch?.rest ?? line.rest;
  if (rest.some((token) => token.kind === "number")) return null;
  const time = stretch?.said ?? {
    ...dayPart(line.said, setting, line.tokens),
    ...dayInMonth(line.said, above.month, setting),
  };
  // `к оплате:` above `аренда 65000`, while `200` below it is the total of a receipt.
  if (isAbove && TO_BE_PAID.test(keysOf(line.words)) && shapeIn(below[0] ?? "", setting).named) {
    return { ...time, refused: "not_yet", sets: undefined };
  }
  // `каждый месяц:` is not about this month, while `планы на декабрь:` are.
  const isAhead = stretch?.said.refused === "future_date";
  const arrangement = arrangementOf(line.rest, titled) ?? arrangementOf(rest, titled, isAhead);
  if (arrangement?.monthly === true && line.said !== null) return { ...arrangement, due: line.said };
  if (arrangement !== null) return { ...time, refused: undefined, ...arrangement };
  const income = incomeSaid(rest, titled);
  if (income !== null) return { ...time, ...income, sets: undefined };
  const tag = isAbove && line.words.length === 0 ? taggedAs(line.tokens, setting) : null;
  if (tag !== null) return { ...time, ...tag };
  const only = onlySays(line, setting);
  const byMeans = line.words.some((token, index) => FROM.test(token.key) || (index === 0 && isByMeans(token, setting)));
  const isNamed = below.length > 0 && !line.words.some((token) => isKnownThing(token.key));
  // `потратил:` ends `доходы:` and `надо заплатить:` above it.
  const isLed = line.tokens.some((token) => isSpendingVerb(token.key));
  const led = isLed ? ({ led: true, income: undefined, refused: undefined } as const) : {};
  if (only !== null && (titled || only.account === undefined || byMeans || isNamed)) {
    if (!titled && isUnfinishedMove(line, setting)) return null;
    return { ...led, ...only, ...time, sets: undefined };
  }
  if (isAbove) {
    // `надо купить`, `купить завтра:`, while `Петя должен` lacks its amount.
    const refused = NOT_SPENT.has(line.words[0]?.key ?? "") ? "not_understood" : refusalOf(line.tokens, setting);
    if ((titled || line.words.length === 1) && refused !== null) return { ...time, refused, sets: undefined };
    // `потратил` above a list.
    if (line.words.length === 0) return { sets: undefined, ...led };
  }
  const category = categoryOf(line.words, setting);
  const account = category === null ? accountWithin(line.words, setting) : null;
  const said = {
    ...led,
    // `платежи в декабре:`, while `коммуналка за октябрь:` may well be paid now.
    ...(line.said !== null || stretch?.isWithin === true ? time : {}),
    ...(account === null ? {} : { account }),
    categoryId: category?.id,
    categoryName: undefined,
    sets: undefined,
  };
  // `сбер:` with no such account must not leave the entries on the one above.
  const card = isAbove && account === null && category === null ? cardSaid(line.words, titled, setting) : null;
  if (card !== null) return { ...said, ...card };
  if (titled) return said;
  if (line.words.some((token) => DENIES.has(token.key))) return null;
  if (category !== null && below.length > 0 && covers(category.id, below, above.categoryId !== undefined, setting))
    return said;
  // `Продукты` with no such category, and `Транспорт` after it, over a single line too.
  const isOfKind = category === null && isKind(line.words) && !lacksPrice(line.words, below);
  if (isOfKind && below.length > (above.isAny === true ? 0 : 1)) return said;
  if (below.length < 2) return null;
  if (isWayBy(line.words, below, setting)) return said;
  const isTitle = line.said !== null || account !== null || isTitleOf(line.words, below, setting);
  if (!isTitle || lacksPrice(line.words, below)) return null;
  return readQuestion({ tokens: line.tokens, tag: null, around: {} }, setting) === null ? said : null;
}

/** `Лидл`, `Чек Лидл`, `Поездка в Будву`, and any words above a list that its last line adds up. */
function isTitleOf(words: readonly Token[], below: readonly string[], setting: Setting): boolean {
  const [first] = words;
  if (first === undefined || words.length > LONGEST_TITLE) return false;
  if (TITLES.test(first.key) || (words.length === 1 && (SHOPS.has(first.key) || TRIPS.has(first.key)))) return true;
  const [place, other] = words.filter(({ key }) => !PREPOSITIONS.has(key) && !WENT_SHOPPING.test(key));
  const isPlace = other === undefined && words.some(({ key }) => /^(?:во?|на)$/.test(key));
  const isKnown = place !== undefined && (isShop(place.key) || TRIP_STEMS.has(stemOf(place.key)));
  if (isPlace && isKnown) return true;
  // `Обед` above `суп 300`, `салат 400` and `итого 700` has no price of its own.
  const [last, ...others] = below.map((line) => shapeIn(line, setting)).reverse();
  const sum = others.reduce((total, { size }) => total + size, 0);
  return last?.tokens.some(saysTotal) === true && Math.abs(sum - last.size) < 0.005;
}

function isKind(words: readonly Token[]): boolean {
  return words.length === 1 && KINDS_OF_THINGS.has(words[0]?.key ?? "");
}

/** `Такси` above `туда 700` and `обратно 800`: the lines below only say where. */
function isWayBy(words: readonly Token[], below: readonly string[], setting: Setting): boolean {
  const isWay = (line: string) => WAY.test(keysOf(shapeIn(line, setting).said));
  return words.length === 1 && isKnownThing(words[0]?.key ?? "") && below.every(isWay);
}

type Inside = { readonly code: string; readonly rest: string };

/** `в евро:`, `расходы в евро:`, `в долларах вчера:`, `лиры:`: the currency of a title and what it says besides. */
function currencyAbove({ tokens, rest, words }: Apart, setting: Setting): Inside | null {
  if (tokens.length > LONGEST_TITLE) return null;
  const found = currencyWithin(rest, words, setting);
  if (found === null) return null;
  const others = tokens.filter((token) => !found.said.includes(token));
  return { code: found.code, rest: others.every((token) => token.kind === "mark") ? "" : joinTokens(others) };
}

/** The currency of a title without its day, and the tokens that say it. `евро:` is the account of this name if any. */
export function currencyWithin(rest: readonly Token[], words: readonly Token[], setting: Setting) {
  // `100 EUR: …` is a sum.
  if (rest.some((token) => token.kind === "number")) return null;
  for (const start of rest.keys()) {
    // `в евро картой`: the account does not belong to the currency.
    const end = rest.findIndex((token, index) => index > start && isByMeans(token, setting));
    const found = currencyIn(end === -1 ? rest : rest.slice(0, end), start, setting.held);
    if (found !== null) return { code: found.code, said: rest.slice(start, found.end) };
  }
  if (accountSaid(words, setting) !== null) return null;
  const place = rest.findIndex((token) => currencyCalled(token, setting.held) !== null);
  const [before, word, after] = [rest[place - 1], rest[place], rest[place + 1]];
  const called = currencyCalled(word, setting.held);
  if (word === undefined || called === null) return null;
  // `турецкие лиры`, `доллары США`, `валюта евро`.
  const country = currencyOfCountry(before, word);
  const isItsOwn = (token: Token) =>
    token === word || (country !== null && token === before) || /^(?:валюта|сша)$/.test(token.key);
  // `евро наличными`, `Будва, евро`, `Турция (лиры)`.
  const others = words.filter((token) => !isItsOwn(token));
  const isAfterMark = /^[,(]$/.test(before?.key ?? "") && word === words.at(-1);
  const isApart = others.length === 0 || isAfterMark || accountSaid(others, setting) !== null;
  const isInBrackets = before?.key === "(" && after?.key === ")";
  const said = rest.filter((token) => isItsOwn(token) || (isInBrackets && (token === before || token === after)));
  return isApart ? { code: country ?? called, said } : null;
}

export const LONGEST_TITLE = 12;

/** `#отпуск`: the category, which is created with the first entry when there is none. */
function taggedAs(tokens: readonly Token[], setting: Setting): Surroundings | null {
  const name = tagOf(tokens);
  if (name === null) return null;
  const category = categoryOf(tokenize(name), setting);
  return category === null ? { categoryName: name } : { categoryId: category.id };
}

/** `Доходы:` and `мне вернули:` make the lines below money that came in, `Расходы:` ends that. */
function incomeSaid(rest: readonly Token[], titled: boolean): Pick<Surroundings, "income"> | null {
  const words = rest.filter((token) => token.kind === "word");
  const [first, other] = words;
  if (first === undefined) return null;
  if (titled || other === undefined) {
    if (LIST_OF_INCOME.test(first.key)) return { income: "income" };
    if (LIST_OF_SPENDING.test(first.key)) return { income: undefined };
  }
  const debt = TAKEN_IN_DEBT.exec(keysOf(words.filter(({ key }) => !FILLERS.has(key))));
  if (debt !== null && (titled || debt.groups?.rest === "")) return { income: "income" };
  const isToMe = words.some((token) => TO_ME.has(token.key));
  const isAside = (token: Token) => TO_ME.has(token.key) || MONEY.has(token.key) || FILLERS.has(token.key);
  const [came, ...others] = words.filter((token) => !isAside(token) && !isPersonDoing(token));
  // `подарили на день рождения:`, `вернули долги:`.
  const isOnly =
    others.length === 0 || (titled && (PREPOSITIONS.has(others[0]?.key ?? "") || DEBT.test(others[0]?.key ?? "")));
  if (came === undefined || !isOnly) return null;
  if (LIST_OF_RETURNS.test(came.key)) {
    // `я вернул:` was paid, and `Петя вернул:` and `вернули долги:` came in.
    if (words.some(({ key }) => /^(?:я|мы)$/.test(key))) return null;
    return { income: words.some((token) => isPersonDoing(token) || DEBT.test(token.key)) ? "income" : "refund" };
  }
  const comes =
    INCOME_VERBS.has(came.key) ||
    BORROWED.test(came.key) ||
    (GIVING_VERBS.has(came.key) &&
      (isToMe || words.some(isPersonDoing) || /^(?:перевели|скинули|кинули)$/.test(came.key)));
  return comes ? { income: "income" } : null;
}

/** `лимиты`, `бюджет на месяц`, `остатки на 12 ноября:`. */
function headingOfList(line: Apart, stands: boolean, setting: Setting): Surroundings | null {
  const { rest, isNow } = peelAsOf(line.tokens, setting);
  const words = rest.filter((token) => token.kind === "word" && !OPENS_LIST.test(token.key));
  const [first, ...others] = words;
  const sets = listOf(first);
  const isTime = ({ key }: Token) =>
    PREPOSITIONS.has(key) || monthOf(key) !== null || spanOf(key) !== null || /^(?:счета[мх]?|этот|текущий)$/.test(key);
  if (sets === undefined || !stands || !(line.tokens.at(-1)?.key === ":" || others.every(isTime))) return null;
  const refused = isNow ? {} : ({ refused: "not_understood" } as const);
  return { ...dayPart(line.said, setting), ...refused, sets };
}

/** A day, an account or both, and nothing else. */
function onlySays(line: Apart, setting: Setting): Surroundings | null {
  const stretch = line.said === null ? stretchIn(line.rest, setting) : null;
  const time = line.said === null ? (stretch?.said ?? null) : dayPart(line.said, setting, line.tokens);
  const words = stretch?.rest.filter((token) => !isIdle(token, setting)) ?? line.words;
  if (time !== null && words.length === 0) return time;
  const account = categoryOf(words, setting) === null ? accountSaid(words, setting) : null;
  return account === null ? null : { ...time, account };
}

type Stretch = { readonly said: Surroundings; readonly rest: readonly Token[]; readonly isWithin: boolean };

/**
 * `октябрь:`, `за прошлую неделю`, `выходные`: the last day of it, as `в октябре такси 700` is read. A month is kept
 * for the days under it.
 */
function stretchIn(given: readonly Token[], setting: Setting): Stretch | null {
  const words = given.map(monthNamed);
  const found = findPeriod(words, setting.today);
  if (found === null || found.period.unit === "day") return null;
  const { from, to, unit } = found.period;
  const rest = without(words, found.start, found.end).filter((token) => token.key !== ":");
  const isWithin = /^во?$/.test(words[found.start]?.key ?? "");
  const month = unit === "month" ? { month: monthIn(from) } : {};
  if (to >= setting.today) return { said: month, rest, isWithin };
  // `декабрь` said in November is the coming one rather than the last.
  const days = (one: string, other: string) => Date.parse(other) - Date.parse(one);
  const hasYear = words.slice(found.start, found.end).some((token) => /^\d{4}$/.test(token.key));
  const coming = shift(from, 1, "year");
  const isAhead = !hasYear && /^(?:month|range)$/.test(unit) && days(setting.today, coming) < days(to, setting.today);
  if (!isAhead) return { said: { day: to, ...month }, rest, isWithin };
  return { said: { refused: "future_date", ...(unit === "month" ? { month: monthIn(coming) } : {}) }, rest, isWithin };
}

/** `октябрьские` as `октябрь`. `Майские` are holidays. */
function monthNamed(token: Token): Token {
  const [, stem = ""] = /^([а-я]{4,8}?)(?:ов)?ск(?:ие|ий|ая|ое)$/.exec(token.key) ?? [];
  const key = [stem, `${stem}ь`].find((name) => name.length > 3 && monthOf(name) !== null);
  return key === undefined ? token : { ...token, key };
}

const keysOf = (tokens: readonly Token[]) => tokens.map(({ key }) => key).join(" ");

function monthIn(day: string): NonNullable<Surroundings["month"]> {
  const { year, month } = partsOf(day);
  return { year, month };
}

/** The day as it holds for other entries. With the `tokens` it was said in, also the month: `в октябре`. */
export function dayPart(said: SaidDay | null, setting: Setting, tokens: readonly Token[] = []): Surroundings {
  if (said === null) return {};
  const settled = pastDay(said, setting.today);
  const named = tokens.some(({ key }) => /^месяц[еа]$/.test(key) || monthOf(key) !== null);
  const month = said.type === "exact" && named ? { month: monthIn(said.day) } : {};
  return { ...("day" in settled ? { day: settled.day } : { refused: settled.problem }), ...month };
}

/** The account in `с карты`, `наличными`, `карта`, when the words say nothing else. */
export function accountSaid(words: readonly Token[], setting: Setting): AccountHit | null {
  const named = FROM.test(words[0]?.key ?? "") ? words.slice(1) : words;
  // `карта:` is the usual card, whatever it is called.
  return wholeAccount(named, setting) ?? (named.length === 1 ? anyCard(named, 0, setting) : null);
}

/** `карте` of `на карте` above `хлеб 120`. Above `45000` and `евро 300` it says what is there. */
function placeAbove({ tokens }: Apart, [first = ""]: readonly string[], setting: Setting): string | null {
  const [lead, ...place] = tokens;
  const isBought = shapeIn(first, setting).named && currencyWord(tokenize(first)[0]) === null;
  if (lead?.key !== "на" || !isBought || !isPlaceForm(place[0]?.key ?? "")) return null;
  const words = place.filter((token) => token.kind === "word");
  return accountSaid(words, setting) !== null || cardSaid(words, false, setting) !== null ? joinTokens(place) : null;
}

const CARD = /^карт(?:а|ы|ой|е|очка|очки|очкой|очке)$/;
/** Without `карта` beside them. The first of them may also be a paper for a border, so it needs its colon. */
const CARD_NAMES = /^(?:виз[аыуе]|визой|visa|мастеркард[аеу]?|mastercard)$/;

/** `банковская карта`, `карта банка`: the usual one. `кредитка`, `карта мужа`, `сбер`: one the ledger does not have. */
function cardSaid(
  words: readonly Token[],
  titled: boolean,
  setting: Setting,
): Pick<Surroundings, "account" | "accountName"> | null {
  const named = FROM.test(words[0]?.key ?? "") ? words.slice(1) : words;
  const [first, next] = named;
  // `на карте:` above `45000` is what the card holds.
  if (first === undefined || first.key === "на") return null;
  const others = named.filter(({ key }) => !CARD.test(key));
  if (others.length === named.length) {
    const isCard = isBankName(first.key) || /^кредитк/.test(first.key) || (titled && CARD_NAMES.test(first.key));
    return isCard && next === undefined ? { accountName: first.text } : null;
  }
  const isUsual =
    others.every(({ key }) => /^банк(?:а|овск(?:ая|ой))$/.test(key)) && setting.cashless.accounts.length > 0;
  if (isUsual) return { account: { ...setting.cashless, end: 0 } };
  // `карта памяти` above a list may lack its price.
  return titled || others.every(isPersonFrom) ? { accountName: joinTokens(named) } : null;
}

/** `с карты хлеб 120, молоко 160`, `наличными хлеб 120`: the account said before everything else. */
export function leadingAccount(tokens: readonly Token[], setting: Setting): AccountHit | null {
  const start = FROM.test(tokens[0]?.key ?? "") ? 1 : 0;
  if (tokens[0] === undefined || (start === 0 && !isByMeans(tokens[0], setting))) return null;
  return paidFrom(tokens, start, setting);
}

/** The account among other words: `лидл картой`, `в макси с карты`. */
function accountWithin(words: readonly Token[], setting: Setting): AccountHit | null {
  for (const [index, token] of words.entries()) {
    const start = FROM.test(token.key) ? index + 1 : isByMeans(token, setting) ? index : null;
    const hit = start === null ? null : paidFrom(words, start, setting);
    if (hit !== null) return hit;
  }
  return accountSaid(words, setting);
}

/** Something that has not happened: `надо купить`, `не купил`, and what is said to the bot, `удали`. */
function refusalOf(tokens: readonly Token[], setting: Setting): UnclearPhrase["reason"] | null {
  const first = tokens.find((token) => token.kind === "word" && !FILLERS.has(token.key))?.key ?? "";
  const planned = readSchedule({ tokens: [...tokens, companion], tag: null, around: {} }, setting);
  if (planned?.type === "unclear" && /^(?:not_understood|not_yet)$/.test(planned.reason)) return planned.reason;
  // `установи баланс карты 45000` is no order to skip it.
  const isOrder = ORDERS.test(first) && !tokens.some((token) => listOf(token) !== undefined);
  return isOrder || isUnreal(tokens) ? "not_understood" : null;
}

/** `продукты` above `хлеб 90` and `молоко 150`, which are bought there, while over `такси 700` it lacks its price. */
function covers(categoryId: string, below: readonly string[], inGroups: boolean, setting: Setting): boolean {
  const input = { categories: setting.categories.map(({ item }) => item), notes: [] };
  const guesses = below.map((line) => guessCategory(line, input));
  return (inGroups || guesses.includes(categoryId)) && guesses.every((guess) => guess === null || guess === categoryId);
}

/** `вчера такси` above `кофе 350` and `обед 900`: a ride without its price, and none of them is a part of it. */
function lacksPrice(words: readonly Token[], below: readonly string[]): boolean {
  const own = kindsOf(words);
  return (
    own.length > 0 &&
    below.every((line) => {
      const others = kindsOf(tokenize(line));
      return others.length > 0 && !others.some((name) => own.includes(name));
    })
  );
}

/** Names of the categories where these words may belong. */
function kindsOf(tokens: readonly Token[]): readonly string[] {
  const names = thingsIn(tokens.map((token) => token.key)).flatMap((thing) => thing.group.names);
  return names.flatMap((line) => line.split(" "));
}

/** What an entry begins with, when that may hold for the entries after it too. */
export type Lead = {
  readonly said: Surroundings;
  readonly time: SaidDay | null;
  /** `вчера: кофе 350`: it covers the lines below as well. */
  readonly colon: boolean;
  readonly led: boolean;
};

/**
 * The day, the account or the title before everything that was bought. Verbs and small words may stand among them:
 * `я вчера купил хлеб 90`, `заплатил картой за интернет 2500`.
 */
export const leadOf = once((text: string, setting: Setting): Lead => {
  const tokens = tokenize(text);
  const colon = tokens.findIndex((token) => token.key === ":");
  const { rest } = peelDay(tokens, setting.today);
  const isOpening = (token: Token) => isIdle(token, setting) || SENDING_WORDS.has(token.key) || MONEY.has(token.key);
  let place = 0;
  let account: AccountHit | null = null;
  for (let token = rest[place]; token !== undefined && token.kind !== "number"; token = rest[place]) {
    const start = FROM.test(token.key) ? place + 1 : isByMeans(token, setting) ? place : null;
    const hit: AccountHit | null = start === null || account !== null ? null : paidFrom(rest, start, setting);
    if (hit === null && !isOpening(token)) break;
    account ??= hit;
    place = hit?.end ?? place + 1;
  }
  const opening = tokens.filter((token) => token.index < (rest[place]?.index ?? tokens.length));
  const { said } = peelDay([...opening, priceStandIn], setting.today);
  // `октябрь: 5-го кофе 350` begins with a day after its title, and `кофе: 350` with the price.
  const next = tokens[colon + 1];
  const isPriceNext = next?.kind === "number" && rest.some((token) => token.index === next.index);
  // `доходы: 5000 мама, 3000 папа` is a list.
  const isTitle = !isPriceNext || LIST_OF_INCOME.test(tokens[colon - 1]?.key ?? "");
  const title = colon > 0 && isTitle ? joinTokens(tokens.slice(0, colon + 1)) : null;
  const tag = tokens[0]?.kind === "tag" ? taggedAs(tokens.slice(0, 1), setting) : null;
  const moves = account !== null && readTransfer({ tokens, tag: null, around: {} }, setting) !== null;
  const acts = opening.some((token) => isSpendingVerb(token.key) && !/ть$/.test(token.key));
  const refused = refusalOf(tokens, setting);
  return {
    said: {
      ...(acts ? { refused: undefined } : {}),
      ...(title === null ? {} : (headingOf(title, [], setting) ?? shareIn(title, setting))),
      ...monthLeading(tokens, setting),
      ...dayPart(said, setting, opening),
      ...(account === null || moves ? {} : { account }),
      ...tag,
      ...(refused === null ? {} : { refused }),
    },
    time: said,
    colon: colon > 0 && (title !== null || opening.some((token) => token.index === colon)),
    led: opening.some((token) => isSpendingVerb(token.key)),
  };
});

/** `вернули 900: Петя 450, Маша 450`, `доходы 125000:`: the parts came in as the whole did. */
export function shareIn(title: string, setting: Setting): Surroundings {
  const { rest } = readApart(title, setting);
  const { paid } = shapeIn(title, setting);
  const said = incomeSaid(
    rest.filter((token) => token.kind === "word" && !paid.some((part) => part.index === token.index)),
    true,
  );
  if (said?.income !== "income") return said ?? {};
  const isEarned = rest.some(({ key }) => LIST_OF_INCOME.test(key) || /^(?:за|под)работал[аи]?$/.test(key));
  return { income: isEarned ? "income" : "share" };
}

/** `в декабре аренда 65000 1-го, интернет 2500 5-го`: the month is said once for all these days. */
function monthLeading(tokens: readonly Token[], setting: Setting): Surroundings {
  const found = monthSaidIn(tokens.slice(0, 4), setting.today);
  const isFirst = found !== null && tokens.slice(0, found.start).every((token) => isIdle(token, setting));
  return isFirst ? { month: { year: found.year, month: found.month } } : {};
}

export type Ending = {
  readonly list: string;
  readonly said: Surroundings;
  /** `всё картой` is about every entry, whatever stands above it. */
  readonly all: boolean;
};

/** `…, всё вчера`, `… (вчера)`, `…. Это было вчера`, `…, картой`: said about the whole list before it. */
export function endingOf(text: string, setting: Setting): Ending | null {
  let ending: Ending | null = null;
  for (const mark of [...text.matchAll(ENDS)].slice(-MOST_ENDS).reverse()) {
    const [list, tail] = [text.slice(0, mark.index), text.slice(mark.index + mark[0].length)];
    const isPrice = isWrittenAmount(tail, [list], setting) || (/^\d+\.\d+$/.test(tail) && !endsWithAmount(list));
    const closing = isPrice ? null : closingOf(tail, setting);
    if (closing === null) break;
    ending = { ...closing, list };
  }
  return ending;
}

/** `обед 12, кофе, 3.5` ends with the price of the coffee, `обед 12, кофе 3, 3.5` with a day. */
function endsWithAmount(list: string): boolean {
  const last = tokenize(list.slice(-50)).at(-1);
  return last?.kind === "number" || currencyWord(last) !== null;
}

const ENDS = /[,.!] | [-–—] | \(| (?=(?:вс[её]|это) )/giu;
const MOST_ENDS = 4;

/** `5.10` under `кофе 3.50` and `булка 1.60` is their total, while under whole prices or a single one it is a day. */
export function isWrittenAmount(text: string, prices: readonly string[], setting: Setting): boolean {
  if (!hasCoins(setting.bareCurrency) || !/^\d{1,2}\.\d{2}$/.test(text)) return false;
  const numbers = prices.join(" ").match(/\d+(?:[.,]\d+)?/g) ?? [];
  return numbers.length > 1 && numbers.some((number) => /[.,]\d{2}$/.test(number));
}

/** `обмен в евро`, `перевёл в евро`. */
function isMoving({ tokens }: Apart, setting: Setting): boolean {
  return readTransfer({ tokens, tag: null, around: {} }, setting) !== null;
}

/** `снял наличные` beside a purchase is a move of its own, while `снял с карты` says how it was paid. */
function isUnfinishedMove({ tokens }: Apart, setting: Setting): boolean {
  if (tokens.some((token) => /^со?$/.test(token.key))) return false;
  const reading = readTransfer({ tokens, tag: null, around: {} }, setting);
  return reading?.type === "unclear" && reading.reason === "no_amount";
}

/** A day or an account that stands after the entries it is about: `вчера`, `(вчера)`, `всё картой`, `это было 11.11`. */
export function closingOf(text: string, setting: Setting): Omit<Ending, "list"> | null {
  if (text.endsWith(":")) return null;
  const line = readApart(text, setting);
  if (line.priced || line.rest.some((token) => token.kind === "number")) return null;
  if (isUnfinishedMove(line, setting)) return null;
  const inside = currencyAbove(line, setting);
  const tag = line.words.length === 0 ? taggedAs(line.tokens, setting) : null;
  // `всё в евро`, `вчера в евро`.
  const beside = inside === null ? line : readApart(inside.rest, setting);
  const others = inside !== null && beside.said === null && beside.words.length === 0 ? {} : onlySays(beside, setting);
  const said = tag ?? (inside === null || others === null ? others : { ...others, currency: inside.code });
  if (said === null || Object.keys(said).length === 0) return null;
  return { said, all: line.tokens.some((token) => token.key === "все") };
}
