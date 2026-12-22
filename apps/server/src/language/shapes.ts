import { type Candidate, chooseAmount, isFare, scanAmounts } from "./amounts.js";
import { isVerb } from "./clauses.js";
import { hasCoins, priceLevel } from "./currencies.js";
import { peelDay } from "./dates.js";
import { roughly } from "./decimals.js";
import { isPersonDoing, isPersonFrom, isPersonTo, looksLikeAdjective, personDative, personName } from "./forms.js";
import { isExactThing, isUsedUp } from "./goods.js";
import { IN_DEBT, kindOf } from "./kinds.js";
import { namesDaily } from "./numbered.js";
import { isOfAccount, MINE, type Setting } from "./setting.js";
import { isLatin, joinTokens, type Token, tokenize } from "./tokens.js";
import { ARRIVING_BILLS, CONJUNCTIONS, FILLERS, GIVING_VERBS, PREPOSITIONS, SENDING_WORDS, TO_ME } from "./words.js";

/** A part of a message as the cutting sees it: is there a price, and what is said besides it. */
export type Shape = {
  /** The price. Null too for a number that is only about the price: `сдача 150`. */
  readonly amount: Candidate | null;
  readonly size: number;
  /** Has words besides the amount, or an emoji instead of them: `☕️ 350`. */
  readonly named: boolean;
  /** `3 булки`: a small leading number that may count what follows. */
  readonly counts: boolean;
  /** `iphone 15`. */
  readonly modelLike: boolean;
  /** `включая чаевые 200` repeats a part of the price. */
  readonly aside: boolean;
  /** `пришло 58600` and nothing else. */
  readonly arrives: boolean;
  /** `перевёл`. */
  readonly sends: boolean;
  /** The words that mean something, without the amount. */
  readonly said: readonly Token[];
  readonly tokens: readonly Token[];
  /** The same without the day. */
  readonly undated: readonly Token[];
  /** Says a day of its own. */
  readonly dated: boolean;
  /** Which of the tokens are the amount. */
  readonly paid: readonly Token[];
  /** `на карту`, `наличными`: the words that name an account. */
  readonly payer: readonly Token[];
  /** The currency of a price that names none. */
  readonly usual: string | undefined;
};

/** `перевёл 100 евро в динары, курс 117` tells the same as `, пришло 11700`. */
const ARRIVED = /^(?:пришл[оаи]|дошл[оаи]|получил[аи]?|получилось|вышло|(?:по )?курсу?)$/;
const ASIDE = /^(?:включая|из (?:них|нее|него|которых|которой|которого)|в том числе)(?: |$)/;

export function shapeOf(text: string, setting: Setting): Shape {
  const all = tokenize(text);
  const tokens = all.filter(({ kind }) => kind !== "tag" && kind !== "emoji");
  const { rest, said } = peelDay(tokens, setting.today, hasCoins(setting.bareCurrency));
  const { held, bareCurrency } = setting;
  const choice = chooseAmount(rest, scanAmounts(rest, held, bareCurrency), bareCurrency);
  const found = choice.type === "amount" ? choice.candidate : null;
  const paid = found === null ? [] : rest.slice(found.start, found.end);
  const words = rest.filter((token) => token.kind === "word" && !paid.includes(token));
  const size = found === null ? 0 : sizeOf(found);
  const bare = found !== null && found.currency === null;
  const next = found === null ? undefined : rest[found.end];
  return {
    amount: found?.weak === true && !isFare(rest, found, bareCurrency) ? null : found,
    size,
    named: words.length > 0 || all.some(({ kind }) => kind === "emoji"),
    counts: bare && found.start === 0 && size < 10 && next?.kind === "word" && !/^(?:на|за)$/.test(next.key),
    modelLike: bare && size < 1000 && found.start > 0 && isLatin(rest[found.start - 1]),
    aside: ASIDE.test(words.map((token) => token.key).join(" ")),
    arrives: ARRIVED.test(words.map((token) => token.key).join(" ")),
    sends: words.some((token) => SENDING_WORDS.has(token.key)),
    said: words.filter((token) => !FILLERS.has(token.key) && !CONJUNCTIONS.has(token.key)),
    tokens,
    undated: rest,
    dated: said !== null,
    paid,
    payer: payerIn(rest, setting).filter((token) => words.includes(token)),
    usual: bareCurrency,
  };
}

/** `наличными`, `на карту`, `с моей карты`: the account with the words that lead to it. */
function payerIn(tokens: readonly Token[], setting: Setting): readonly Token[] {
  const found: Token[] = [];
  let lead: Token[] = [];
  for (const token of tokens) {
    if (isOfAccount(token, setting)) found.push(...lead, token);
    const goesOn = lead.length > 0 && (MINE.test(token.key) || looksLikeAdjective(token.key));
    lead = /^(?:со?|из|на|в)$/.test(token.key) ? [token] : goesOn ? [...lead, token] : [];
  }
  return found;
}

export function sizeOf(item: Candidate): number {
  return roughly(item.value);
}

/**
 * A part may leave out what an earlier one said: `такси 500, 600` is two rides, `перевёл маме 5000, Саше 3000` two
 * transfers. Null when the parts do not make a list.
 */
export function carryOver(sources: readonly string[], shapes: readonly Shape[]): readonly string[] | null {
  const [first] = shapes;
  if (first === undefined || shapes.every((shape) => !shape.named)) return sources;
  // `350, кофе 120`: 350 for what?
  if (!first.named && first.amount?.currency == null) return null;
  const common = commonCurrency(shapes);
  const carried: string[] = [];
  let named = first;
  let said: Told = { loan: null, owed: null, leading: null, giving: null };
  /** `вчера кофе 180, сегодня 200, 300`: the day of the name holds until another one is said. */
  let isMovedOn = false;
  /** `отель 100 евро, такси 700, кофе 90`: from the ride on the prices are in dinars again. */
  let isBack = false;
  for (const [index, source] of sources.entries()) {
    const shape = shapes[index] ?? first;
    const lead = said.leading === null || !shape.named ? null : leadOf(said.leading, shape);
    const shared = sharedCurrency(shape, common, lead !== null);
    isBack ||= shape.amount?.currency === null && first.amount?.currency != null && isTooDear(shape, first);
    const currency = isBack && shape.size >= SMALLEST_BARE ? null : shared;
    if (index > 0 && isShareOf(shape, named)) {
      const words = (isMovedOn || shape.dated ? named.undated : named.tokens).filter((token) => token.kind === "word");
      const name = words.filter((token) => !named.paid.includes(token) && !named.payer.includes(token));
      carried.push(`${joinTokens(name)} ${currency === null ? source : withCurrency(shape, currency)}`);
      continue;
    }
    if (shape.named) {
      const priced = currency === null ? source : withCurrency(shape, currency);
      carried.push(index === 0 ? priced : completed(priced, { shape, first, named, lead, said }));
      said = toldBy(shape, said, lead !== null);
      named = shape;
      isMovedOn = false;
      continue;
    }
    isMovedOn ||= shape.dated;
    // `наличные 12000, евро 15000`: written first, the currency is a name of its own.
    const own = shape.amount?.currency != null && /^\p{L}/u.test(source);
    const alike = !own && moneyOf(named) === moneyOf(shape) && isClose(named, shape);
    const both = sharedCurrency(named, common) !== null;
    // `зп 1000 евро, 50000 динар`: far too different to be one sum said twice. `получил 5000, 100 евро` came in too.
    const isTold = named.amount?.currency != null || kindOf(named.undated).type !== "expense";
    const isOther = !own && shape.amount?.currency != null && !first.tokens.some(isMoved);
    const isPaidToo = isOther && isTold && timesApart(named, shape) > ONE_SUM;
    // `кофе 2, 3 евро`: two of them for 3.
    if (both && named.size < 10) return null;
    if (currency !== null || alike || both || isPaidToo) {
      const amount = currency === null ? source : `${source} ${currency}`;
      carried.push(isMovedOn ? onOtherDay(named, shape, currency) : withAmount(named, amount));
      continue;
    }
    // `снял 5000 рублей, 5700 динар` and `обед 12 евро, 1400 динар` say one sum twice.
    const again = named.amount?.currency != null || first.tokens.some(isMoved);
    // `квартира, 3 этаж, 120000 евро`: the small number was not a price.
    if (shape.amount?.currency == null || again || shape.size >= named.size * 1000) return null;
    // `кофе 250, такси 700, 5 евро`: other money, so nothing tells what it was for.
    carried.push(source);
  }
  return carried;
}

/** `зарплата 90000 на карту, 30000 наличными`, `продукты 500 налом, 700 картой`: one entry over two accounts. */
function isShareOf({ said, payer }: Shape, named: Shape): boolean {
  const isAccount = said.length > 0 && said.every((token) => payer.includes(token));
  if (!isAccount || named.payer.length === 0 || named.said.every((token) => named.payer.includes(token))) return false;
  // `получил 90000 на карту, 5000 на вклад`: the money is put away later. What is paid goes out of an account only.
  if (kindOf(named.undated).type !== "expense") return !payer.some((token) => SAVED.test(token.key));
  return ![...payer, ...named.payer].some((token) => token.key === "на" || token.key === "в");
}
export const SAVED = /^(?:вклад|депозит|копил|накоп|сбереж|заначк|брокер)/;

export function moneyOf({ amount, usual }: Shape): string | undefined {
  return amount?.currency ?? usual;
}

/** How many times one sum is larger than the other, whatever they are in. */
export function timesApart(one: Shape, other: Shape): number {
  const [first = 0, second = 0] = [one, other].map((shape) => shape.size / priceLevel(moneyOf(shape)));
  return Math.max(first, second) / Math.min(first, second);
}
/** Rates of the day and a fee never make one sum look so different in two currencies. */
export const ONE_SUM = 1.5;

export function isMoved(token: Token): boolean {
  return SENDING_WORDS.has(token.key) || /^(?:сня|сним|обнал|полож|попол|перекин|(?:об|по|раз)?менял)/.test(token.key);
}

/** The only currency written in a list, and what was done with the money in it. */
type Common = {
  readonly code: string;
  readonly deeds: ReadonlySet<Deed>;
  readonly first: Shape | undefined;
  readonly last: Shape | undefined;
};
type Deed = "came" | "moved" | "paid";

function commonCurrency(shapes: readonly Shape[]): Common | null {
  const [code, other] = new Set(shapes.flatMap((shape) => shape.amount?.currency ?? []));
  if (code === undefined || other !== undefined) return null;
  const deeds = shapes.flatMap((shape) => (shape.amount?.currency === code ? (deedOf(shape) ?? []) : []));
  return { code, deeds: new Set(deeds), first: shapes[0], last: shapes.at(-1) };
}

/** Null for a part that names nothing but a person, so that an earlier one tells: `Саше 50`. */
function deedOf({ said, tokens, undated }: Shape): Deed | null {
  const words = said.filter((token) => !PREPOSITIONS.has(token.key));
  // `купил 100 евро за 11700`.
  if (tokens.some(isMoved) || (words.length === 1 && /^(?:купил|продал|сдал|взял)[аи]?$/.test(words[0]?.key ?? "")))
    return "moved";
  if (words.every((token) => isPersonTo(token) || isPersonDoing(token) || isPersonFrom(token))) return null;
  return kindOf(undated).type === "income" ? "came" : "paid";
}

/**
 * The currency a bare price takes from the only one written: `кофе 3,5 евро, круассан 2` and `кофе 2, такси 7 евро`,
 * while `обед 12 евро, такси 700` changes money. `isLed` says that an earlier verb goes on for this part.
 */
function sharedCurrency(shape: Shape, common: Common | null, isLed = false): string | null {
  if (common === null || shape.amount?.currency != null) return null;
  const { code, deeds, first, last } = common;
  // `зп 1000 евро, кофе 350`, `снял 200 евро, такси 700`: what came in or was moved says nothing about what was paid.
  const deed = isLed ? null : deedOf(shape);
  if (deed !== null && [...deeds].some((other) => other !== deed)) return null;
  if (first?.amount?.currency === code) return isClose(first, shape) ? code : null;
  // Said at the end, it covers the earlier prices only if they make sense in it: `кофе 350, отель 200 евро`.
  if (last?.amount?.currency !== code || code === shape.usual || !isClose(last, shape)) return null;
  const coins = hasCoins(shape.usual);
  const fits = hasCoins(code) === coins || (coins ? shape.size >= SMALLEST_BARE : shape.size < SMALLEST_BARE);
  return fits ? code : null;
}

/** Prices without a currency are seldom lower in dinars, and seldom higher in euros. */
const SMALLEST_BARE = 50;

/**
 * `отель 100 евро, такси 700` goes back to dinars: nobody pays hundreds of euros for food or a ride, nor for most
 * other things beside a price three times lower.
 */
function isTooDear(shape: Shape, first: Shape): boolean {
  if (hasCoins(shape.usual) || !hasCoins(moneyOf(first)) || shape.size < 100) return false;
  if (namesDaily(shape.said) || !isClose(first, shape)) return true;
  // `дал Пете 100 евро, Маше 300`, `билет 120 евро, отель 400`.
  const isUsuallyDear = deedOf(shape) === null || shape.said.some(({ key }) => DEAR.test(key));
  return !isUsuallyDear && shape.size >= first.size * 3;
}
const DEAR =
  /^(?:отел|гостиниц|хостел|апартамент|(?:авиа)?билет|перелет|самолет|тур$|аренд|квартир|страхов|залог|депозит)/;

/** What the parts read so far say about the next ones. */
type Told = {
  /** `занял у Пети`, `дал Пете`: a later `вернул 3000` is about this money. */
  readonly loan: { readonly person: Token | undefined; readonly taken: boolean } | null;
  /** `кредит 15000`: a later `проценты 1200` belong to it. */
  readonly owed: string | null;
  /** The last part with a verb, as long as the next ones go on with it: `вернули 5000 за куртку и 3000 за кроссовки`. */
  readonly leading: Shape | null;
  /** The verb of `Петя скинул 3000`, for whoever is named after it. */
  readonly giving: Token | null;
};

function toldBy(shape: Shape, before: Told, isLed: boolean): Told {
  const { said, undated } = shape;
  // `вчера занял у Пети 5000`: the day is not the one who did it.
  const { lead, type } = kindOf(undated);
  const person = said.find((token) => isPersonTo(token) || isPersonFrom(token) || isPersonDoing(token));
  const gives = said.some((token) => /^дал[аи]?$/.test(token.key)) && person !== undefined && type === "expense";
  const isLead = said.some((token) => isVerb(token) || token.key === "возврат");
  const giving = type !== "expense" && said.some(isPersonDoing) && said.find((token) => GIVING_VERBS.has(token.key));
  return {
    loan: lead === IN_DEBT.lead || gives ? { person, taken: type === "income" } : before.loan,
    owed: loanIn(said) ?? before.owed,
    leading: isLead ? shape : isLed ? before.leading : null,
    giving: giving || before.giving,
  };
}

/** `кредиту` for `кредит 15000`. Null when no loan is named. */
export function loanIn(tokens: readonly Token[]): string | null {
  return LOAN_DATIVES.find(([start]) => tokens.some((token) => token.key.startsWith(start)))?.[1] ?? null;
}

/** `проценты 1200 по кредиту` for `проценты 1200` after `кредит 15000`, in the same line or below. Null for others. */
export function interestOn(source: string, { said }: Shape, owed: string | null): string | null {
  const isInterest = said.length > 0 && said.every((token) => /^процент/.test(token.key));
  return owed !== null && isInterest ? `${source} по ${owed}` : null;
}

const LOAN_DATIVES = [
  ["кредит", "кредиту"],
  ["автокредит", "автокредиту"],
  ["ипотек", "ипотеке"],
  ["рассрочк", "рассрочке"],
  ["займ", "займу"],
  ["микрозайм", "микрозайму"],
] as const;

/**
 * The verb of an earlier part when it goes on for this one, which has none: `продала платье 2500 и туфли 1500`,
 * `взял 5000 у Пети и 3000 у Коли`. In `продала платье 2500, такси 700` the ride was paid.
 */
function leadOf(leading: Shape, shape: Shape): string | null {
  if (shape.said.some(isVerb) || kindOf(shape.undated).type !== "expense") return null;
  const type = kindOf(leading.undated).type;
  const verb = leading.said.find((token) => isVerb(token) || token.key === "возврат");
  if (type === "expense" || verb === undefined) return null;
  const [first, second, third] = shape.said;
  if (first?.key === "у" && isPersonFrom(second)) {
    return third === undefined && leading.said.some((token) => token.key === "у") ? verb.text : null;
  }
  const things = shape.said.filter((token) => !PREPOSITIONS.has(token.key));
  const [thing] = things;
  if (thing === undefined || things.some((token) => isPersonTo(token))) return null;
  // `получил зп 100000, мама 5000`.
  if (isPersonDoing(thing)) return things.length === 1 && /^получил/.test(verb.key) ? verb.text : null;
  const isFor = first?.key === "за" && leading.said.some((token) => token.key === "за");
  const isAlike = startsWithAmount(leading) === startsWithAmount(shape);
  const isBill =
    isUsedUp(thing.key) || ARRIVING_BILLS.has(thing.key) || /^(?:кредит|ипотек|аренд|налог|взнос)/.test(thing.key);
  // Nobody earns `700 за такси`, but it may be given back.
  if (isBill && !(isFor && isAlike && startsWithAmount(shape) && /^верну/.test(verb.key))) return null;
  if (!isFor && !(isAlike && isHandedOver(verb, thing))) return null;
  // `мне заплатили 5000 за сайт и 3000 за логотип`.
  return GIVING_VERBS.has(verb.key) && !/^верну/.test(verb.key) ? `мне ${verb.text}` : verb.text;
}

/** `вернула платье`, `продал велосипед`. After the verb `куртка` begins another entry, and `куртку` goes on. */
function isHandedOver(verb: Token, thing: Token): boolean {
  if (verb.key === "возврат") return true;
  return /^(?:верну|возврат|сда|прода)л/.test(verb.key) && !(/[ая]$/.test(thing.key) && isExactThing(thing.key));
}

/** `5000 за куртку`, unlike `куртка 5000`. */
function startsWithAmount({ said, paid }: Shape): boolean {
  const word = said.find((token) => !isVerb(token) && token.key !== "возврат" && !TO_ME.has(token.key));
  return (paid[0]?.index ?? 0) < (word?.index ?? 0);
}

type Part = {
  readonly shape: Shape;
  readonly first: Shape;
  /** The last part with words of its own. */
  readonly named: Shape;
  readonly lead: string | null;
  readonly said: Told;
};

/** A part with what an earlier one said for it: the verb of sending, or the thing the money was about. */
function completed(source: string, { shape, first, named, lead, said: told }: Part): string {
  const { said, sends } = shape;
  const [word] = said;
  const [sending] = first.said;
  if (isPersonTo(word) && !sends && sending !== undefined && SENDING_WORDS.has(sending.key)) {
    return `${sending.text} ${source}`;
  }
  if (lead !== null) return `${lead} ${source}`;
  const interest = interestOn(source, shape, told.owed);
  if (interest !== null) return interest;
  const own = said.filter((token) => !/^(?:он|она|они)$/.test(token.key));
  const [verb] = own;
  if (own.length !== 1 || verb === undefined) return source;
  if (/^(?:верну(?:ли|л|ла|лось|лись)|отдал[аи]?)$/.test(verb.key)) {
    return broughtBack(source.replace(/^(?:(?:но|а|и|он|она|они) )+/i, ""), told.loan, named);
  }
  // `Петя скинул 3000, Маша 2000`, `обед 900, скинули Петя 450, Маша 450`.
  if (isPersonDoing(verb) && told.giving !== null) return `мне ${told.giving.text} ${source}`;
  return /^(?:туда|обратно|назад)$/.test(verb.key) ? `${thingOfPart(named)} ${source}`.trim() : source;
}

/** `такси 700, но вернули 200`, `занял у Пети 5000, вернул 3000`, `дал Пете 5000, он вернул 3000`. */
function broughtBack(source: string, loan: Told["loan"], named: Shape): string {
  if (loan === null) return /^отда|\sотда/i.test(source) ? source : `${source} ${thingOfPart(named)}`.trim();
  const { person, taken } = loan;
  if (taken) return `${source} долг ${person === undefined ? "" : (personDative(person) ?? "")}`.trim();
  const name = person === undefined || isPersonDoing(person) ? person?.text : personName(person);
  return `${name ?? "мне"} ${source}`;
}

/** What a part was about: `такси`, and `Петя` for `перевёл Пете`. */
function thingOfPart({ said }: Shape): string {
  const thing = said.find((token) => !isVerb(token) && !PREPOSITIONS.has(token.key) && !SENDING_WORDS.has(token.key));
  return thing === undefined ? "" : ((isPersonTo(thing) ? personName(thing) : null) ?? thing.text);
}

/** Prices of one kind of thing are of one order. */
function isClose(one: Shape, other: Shape): boolean {
  return Math.max(one.size, other.size) < Math.min(one.size, other.size) * 10;
}

/** The same words with the currency after the amount. */
function withCurrency({ tokens, paid }: Shape, code: string): string {
  const place = tokens.findIndex((token) => token.index === paid.at(-1)?.index) + 1;
  return `${joinTokens(tokens.slice(0, place))} ${code} ${joinTokens(tokens.slice(place))}`.trim();
}

/** The same words with another amount: `такси 500` and `600` give `такси 600`. */
function withAmount({ tokens, paid }: Shape, amount: string): string {
  const place = tokens.findIndex((token) => token.index === paid[0]?.index);
  const before = tokens.slice(0, place);
  if (before.some((token) => token.kind === "word")) return `${joinTokens(before)} ${amount}`;
  return `${amount} ${joinTokens(tokens.filter((token) => token.kind === "word" && !paid.includes(token)))}`;
}

/** `вчера кофе 180` and `сегодня 200` give `сегодня кофе 200`: the new day stands first, so it holds further too. */
function onOtherDay({ undated, paid }: Shape, shape: Shape, currency: string | null): string {
  const words = undated.filter((token) => token.kind === "word" && !paid.includes(token));
  const place = shape.tokens.findIndex((token) => token.index === shape.paid[0]?.index);
  const groups = [shape.tokens.slice(0, place), words, shape.tokens.slice(place)].map(joinTokens);
  return [...groups, currency ?? ""].filter((text) => text !== "").join(" ");
}
