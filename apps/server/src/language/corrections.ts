import { guessCategory } from "../guess.js";
import type { Correction, KnownAccount } from "../intents.js";
import { type Candidate, chooseAmount, countsThings, minorOf, scanAmounts } from "./amounts.js";
import { currencyWord, hasCoins } from "./currencies.js";
import { companion, dayAt, pastDay, peelDay } from "./dates.js";
import { comparesAmounts, type Difference, differenceIn, EXTRA, pointsAtLatest } from "./differences.js";
import { remainsOf } from "./entries.js";
import { isAccountWord, looksLikeAdjective, stemOf } from "./forms.js";
import { isKnownThing, thingOf } from "./goods.js";
import { noteOf } from "./note.js";
import { readOrdinal } from "./numbers.js";
import { isMistake, removalIn, saysReturned } from "./removals.js";
import {
  type AccountHit,
  accountAt,
  categoryOf,
  instantOf,
  type Setting,
  settleAccount,
  sharedName,
} from "./setting.js";
import { findPhrase, isLatin, type Token, tokenize, without } from "./tokens.js";
import { CONJUNCTIONS, INCOME_NOUNS, MONEY, PREPOSITIONS, wordSet } from "./words.js";

/** Words that only introduce the change: `нет, это было вчера`, `поменяй категорию на еду`, `в итоге 450`. */
const LEAD_IN = wordSet(
  "нет не это было была был были а самом деле точнее вернее должно быть исправь исправить поправь поправить поменяй поменять",
  "измени изменить замени заменить поставь перенеси перенести перекинь перекинуть передвинь передвинуть сдвинь сдвинуть",
  "назови назовите переименуй перепиши увеличь увеличить уменьши уменьшить подними снизь",
  "сумма сумму дата дату день число числом",
  "категория категорию категории счет счета валюта валюту записано запиши просто добавь пусть будет стоило стоил стоит",
  "да ага ок окей спасибо спс пожалуйста примечание заметка заметку название описание комментарий там тут и ой упс извини",
  "прости ошибся ошиблась ошибка опечатка надо нужно вообще все-таки уже неверно неправильно всё все верно правильно",
  "спиши списать списано отнеси смени сменить сделай подпиши напиши обозначь оплатил оплатила платил платила цена note comment",
  "стоп супер хорошо отлично класс понял поняла понятно другой другая другую другое",
  "тогда значит кстати ну вот",
  "получилось вышло выходит оказалось итоге итого всего давай скорее лучше думаю наверное кажется похоже то есть хотя вместе включая",
);
/** Orders to change what is there. What stands between them and `на` is the old value: `замени кофе на чай`. */
export const CHANGE =
  /^(?:исправь|исправить|поправь|поменяй|поменять|измени|изменить|замени|заменить|смени|сменить|перенеси|перенести|перекинь|перекинуть|переименуй|перепиши)$/;
/** Said about something else than this entry. */
const ASKS = /^(?:сколько|покажи|повтори|найди|почему|зачем|когда|где|какой|какая|какие|что)$/;
const KINDS = [
  [/^(?:доход|доходы|доходом|приход|зачисление|поступление|получил[аи]?|пришл[оаи])$/, "income"],
  [/^(?:расход|расходы|расходом|трата|тратой|покупка)$/, "expense"],
  [/^возврат(?:ом)?$/, "refund"],
] as const;
/** Kinds of purchases, not purchases: `это еда` files an entry and does not name it. */
const COLLECTIVE = new Set(
  "еда питание продукты одежда обувь ресторан ресторанный транспорт проезд спорт здоровье медицина красота развлечения связь быт жилье дом техника электроника образование учеба путешествия подарки хобби общепит фастфуд супермаркет животные дети алкоголь напитки"
    .split(" ")
    .map(stemOf),
);

/**
 * Reads a reply to the confirmation of an entry: every part that says something new becomes a field, and words
 * that fit nothing else become the new note. Null for a question or a request that is not about the entry, and
 * `unclear` for a change that cannot be made this way: a note made of the words of the request would look like a
 * success.
 */
export function readChange(text: string, setting: Setting): Correction | null {
  const tagged = splitTag(withoutPoliteness(tokenize(text)));
  const words = tagged.rest.filter((token) => token.kind === "word");
  if (ASKS.test(words[0]?.key ?? "")) return null;
  if (tagged.tag === null && (isMistake(words) || removalIn(tagged.rest)?.rest.length === 0)) return { remove: true };
  const difference = tagged.tag === null ? differenceIn(tagged.rest, setting) : null;
  if (difference !== null) {
    // `добавь 50 к такси` in reply to another entry.
    return pointsAtLatest(difference.target) ? changeBy(difference, setting) : { unclear: "not_understood" };
  }
  if (isImpossible(tagged.rest, words)) return { unclear: asksToCount(tagged.rest) ? "sum_needed" : "not_understood" };
  const movedTo = dayNumber(dropDenied(tagged.rest, setting));
  if (movedTo === null) return { unclear: "not_understood" };
  const tokens = ontoDay(movedTo, setting);
  if (tokens.length === 0 && tagged.tag === null) return { unclear: "not_understood" };
  const written = lonelyDay(tokens, setting);
  const dated = peelDay(written, setting.today);
  const settled = dated.said === null ? null : pastDay(dated.said, setting.today);
  if (settled !== null && "problem" in settled) return { unclear: settled.problem };
  const rest = dated.rest.filter((token) => token !== companion);
  const kind = peelKind(rest);
  const placed = peelPlace(kind.rest, setting);
  const choice = chooseAmount(placed.rest, scanAmounts(placed.rest, setting.held));
  if (choice.type === "unclear") return { unclear: choice.reason };
  const found = choice.type === "amount" ? choice.candidate : null;
  const amount = found !== null && isPartOfNote(placed.rest, found, setting) ? null : found;
  const loose = amount === null ? peelCurrency(placed.rest) : { rest: placed.rest, currency: amount.currency };
  const account = settleAccount(placed.hit, { written: loose.currency, usual: setting.bareCurrency });
  const accountName = account === null ? sharedName(placed.hit) : undefined;
  const amountMinor = amount === null ? undefined : minorFor(amount, account, setting);
  if (amountMinor === null) return { unclear: "bad_amount" };
  if (saysReturned(rest.filter((token) => token.kind === "word"))) return { unclear: "returned", amountMinor };
  const named = nameChange(loose.rest, amount, setting);
  if (named.unclear !== undefined) return named;
  return {
    ...(kind.kind === undefined ? {} : { kind: kind.kind }),
    ...(amountMinor === undefined ? {} : { amountMinor }),
    ...(loose.currency === null ? {} : { currency: loose.currency }),
    ...(settled === null ? {} : { occurredAt: instantOf(setting, settled.day) }),
    ...(account === null ? {} : { accountId: account.id }),
    ...(accountName === undefined ? {} : { accountName }),
    ...(tagged.tag === null ? named : { ...named, categoryId: undefined, categoryName: tagged.tag }),
  };
}

/** `кафе, пожалуйста` is `кафе`. A word of thanks and nothing else stays. */
function withoutPoliteness(tokens: readonly Token[]): readonly Token[] {
  const kept = tokens.filter((token) => !/^(?:пожалуйста|плиз|плз|пж|пжл|спасибо|спс)$/.test(token.key));
  return kept.some((token) => token.kind !== "mark") ? kept : tokens;
}

function changeBy({ amount, shrinks }: Difference, setting: Setting): Correction {
  const minor = minorFor(amount, null, setting);
  if (minor === null) return { unclear: "bad_amount" };
  return { addMinor: shrinks ? -minor : minor, ...(amount.currency === null ? {} : { currency: amount.currency }) };
}

/** A word that only introduces what is said. */
export function leads(token: Token | undefined): boolean {
  const key = token?.key ?? "";
  // `исправьте`, `поменяйте`.
  return LEAD_IN.has(key) || (key.endsWith("те") && LEAD_IN.has(key.slice(0, -2)));
}

/** Where the first word that is more than an introduction stands, or -1. */
export function firstSaid(tokens: readonly Token[]): number {
  return tokens.findIndex((token) => token.kind !== "mark" && token.kind !== "emoji" && !leads(token));
}

/**
 * Changes that say what to do and not what to put: `убери категорию`, `+100`, `в два раза больше`, `ещё такси 200`,
 * `это перевод`, `не расход`, `другой счёт`.
 */
function isImpossible(tokens: readonly Token[], words: readonly Token[]): boolean {
  const has = (pattern: RegExp) => words.some((token) => pattern.test(token.key));
  const number = tokens.findIndex((token) => token.kind === "number");
  if (removalIn(tokens) !== null || has(/^(?:перевод|переводом|перевел|перевела)$/)) return true;
  // `переведи в евро` asks for the rate, and `в евро` only names the currency.
  if (has(/^(?:переведи|переводи|конвертируй|пересчитай|посчитай|верни|удаляй|трогай|меняй)(?:те)?$/)) return true;
  if (words[0]?.key === "без" || has(/^(?:другой|другая|другую|другое)$/)) return true;
  // `+ 50`, `- 50`, `+ чаевые 50`, while `- чай 90` begins with a dash.
  if (/^[+-]$/.test(tokens[0]?.key ?? "") && (number === 1 || (number !== -1 && tokens[0]?.key === "+"))) return true;
  if (has(/^(?:умножь|раздели|подели|пополам|половин[ау])$/)) return true;
  if (tokens[firstSaid(tokens)]?.key === "еще" || (number !== -1 && has(/^(?:плюс|минус)$/))) return true;
  // `увеличь до 500` names the whole.
  if (number !== -1 && tokens[number - 1]?.key !== "до" && words.some(({ key }) => comparesAmounts(key))) return true;
  if (has(/^(?:больше|меньше)$/) && has(/^раза?$/)) return true;
  // `не расход` denies and says nothing new. `не, 350` and `не 350, а 450` do.
  const denied = words.findIndex((token) => token.key === "не");
  const first = words.slice(0, Math.max(denied, 0)).every(leads);
  return denied !== -1 && first && words.length === denied + 2 && number === -1;
}

/** `+50 рсд`, `+ чаевые 50`, `увеличь на 10%`, `раздели пополам`: the new sum has to be counted from the old one. */
function asksToCount(tokens: readonly Token[]): boolean {
  const counts =
    /^(?:умножь|раздели|подели|пополам|половин[ау]|плюс|минус|раза?|процент\S*|дв[ае]|три|четыре|пять|двоих|троих)$/;
  const isCount = ({ key, kind }: Token) => kind === "number" || counts.test(key) || comparesAmounts(key);
  const isBeside = (token: Token) => isAbout(token) || EXTRA.test(token.key) || currencyWord(token) !== null;
  return tokens.some(isCount) && tokens.every((token) => token.kind !== "word" || isCount(token) || isBeside(token));
}

function isAbout(token: Token): boolean {
  return leads(token) || PREPOSITIONS.has(token.key);
}

function splitTag(tokens: readonly Token[]): { readonly rest: readonly Token[]; readonly tag: string | null } {
  const tag = tokens.find((token) => token.kind === "tag");
  const name = tag?.text.slice(1).replaceAll("_", " ").trim() ?? "";
  return { rest: tokens.filter((token) => token.kind !== "tag"), tag: name === "" ? null : name };
}

/** `350 → 450`, `350 на 450`, `не 350 450`: where the second of two numbers begins, or -1. */
export function secondNumber(tokens: readonly Token[]): number {
  const first = tokens.findIndex((token) => token.kind === "number");
  const before = tokens.slice(0, Math.max(first, 0)).filter((token) => token.kind === "word" && token.key !== "с");
  if (first === -1 || !before.every(leads)) return -1;
  const unit = currencyWord(tokens[first + 1]) === null ? 1 : 2;
  const between = tokens[first + unit]?.key ?? "";
  if (/^(?:→|на|до|-)$/.test(between) && tokens[first + unit + 1]?.kind === "number") return first + unit + 1;
  const denied = tokens[first - 1]?.key === "не";
  return denied && tokens[first + unit]?.kind === "number" ? first + unit : -1;
}

/**
 * Only the new value stays of `не 350, а 450`, `не 350, 450`, `450, а не 350`, `кафе, не продукты`, `450 вместо 350`,
 * `с 350 на 450`, `из кафе в продукты`, `с карты на наличные` and `замени кофе на чай`.
 */
export function dropDenied(typed: readonly Token[], setting: Setting): readonly Token[] {
  const tokens = dropReplaced(typed);
  const instead = findPhrase(tokens, ["вместо"]);
  if (instead > 0 && firstSaid(tokens) < instead) return tokens.slice(0, instead);
  if (instead !== -1) return tokens.slice(instead + 2);
  const from = firstSaid(tokens);
  const to = tokens.findIndex((token, index) => index > from + 1 && /^(?:на|в|во|к)$/.test(token.key));
  const isMoved = /^(?:с|со|из)$/.test(tokens[from]?.key ?? "") && to !== -1;
  if (isMoved && isOldValue(tokens.slice(from + 1, to), setting)) return tokens.slice(to + 1);
  const second = secondNumber(tokens);
  if (second !== -1) return tokens.slice(second);
  const not = findPhrase(tokens, ["не"]);
  if (not === -1) return tokens;
  const end = tokens.findIndex((token, index) => index > not + 1 && (token.key === "," || token.key === "а"));
  const [previous, next] = [tokens[not - 1], tokens[not + 1]];
  // `450, а не 350`, `450 не 350`, `чай, не кофе`, and `кофе, а не чай, и вчера`, which denies up to the next comma.
  const already = next?.kind === "number" && tokens.slice(0, not).some((token) => token.kind === "number");
  // `кофе, не горячий` only describes it.
  const other = previous?.key === "," && firstSaid(tokens) < not && !looksLikeAdjective(next?.key ?? "");
  if (not > 0 && (previous?.key === "а" || ((already || other) && end === -1))) {
    const start = previous?.key === "а" || previous?.key === "," ? not - 1 : not;
    return [...tokens.slice(0, start), ...(end === -1 ? [] : tokens.slice(end))];
  }
  // `не, 350` and `не то, 350`.
  if (end === -1 || next === undefined || next.key === ",") return tokens;
  const after = tokens[end + 1]?.key === "а" ? end + 2 : end + 1;
  return [...tokens.slice(0, not), ...tokens.slice(after)];
}

/** `замени кофе на чай`, `перенеси обед на вчера`: the words before `на` are what the entry says now. */
function dropReplaced(tokens: readonly Token[]): readonly Token[] {
  const verb = tokens.findIndex((token) => token.kind === "word" && !/^(?:нет|ой|да|а|и)$/.test(token.key));
  const to = tokens.findIndex((token, index) => index > verb && /^(?:на|в|во)$/.test(token.key));
  if (verb === -1 || to === -1 || !CHANGE.test(tokens[verb]?.key ?? "")) return tokens;
  const old = tokens.slice(verb + 1, to);
  const isNamed =
    old.some((token) => token.kind === "word" && !leads(token)) && old.every(({ kind }) => kind === "word");
  return isNamed ? without(tokens, verb + 1, to) : tokens;
}

/** A sum, an account, a category or a known purchase: `с вокзала на дачу` has none of them. */
export function isOldValue(tokens: readonly Token[], setting: Setting): boolean {
  if (tokens[0]?.kind === "number" || accountAt(tokens, 0, setting) !== null) return true;
  return categoryOf(tokens, setting) !== null || (tokens.length === 1 && isKnownThing(tokens[0]?.key ?? ""));
}

/** Completes `шестого` and `перенеси на 10` to a day of the month. */
const OF_MONTH: Token = { text: "числа", key: "числа", kind: "word", index: -1, spaced: true };

/**
 * A day said by its number: `шестого`, `это было двадцать пятого`, `перенеси на 10`, `дата 10`. Null for a number that
 * is to be a day and cannot be one.
 */
function dayNumber(tokens: readonly Token[]): readonly Token[] | null {
  const isSaid = (token: Token) => token.kind !== "mark" && !leads(token) && !PREPOSITIONS.has(token.key);
  const start = tokens.findIndex(isSaid);
  const said = tokens.slice(start).filter(isSaid);
  const ordinal = readOrdinal(tokens, start);
  const asksDay = tokens.some(({ key }) => /^(?:перенес|передвин|сдвин|дат[ау]$|число$)/.test(key));
  const isGenitive = /[ое]го$/.test(tokens[(ordinal?.end ?? 0) - 1]?.key ?? "");
  if (ordinal !== null && ordinal.end - start === said.length && (isGenitive || asksDay)) {
    return [...tokens.slice(0, ordinal.end), OF_MONTH, ...tokens.slice(ordinal.end)];
  }
  const [only] = said;
  if (!asksDay || said.length !== 1 || only?.kind !== "number" || !/^\d+$/.test(only.key)) return tokens;
  const day = Number(only.key);
  return day >= 1 && day <= 31 ? [...tokens.slice(0, start + 1), OF_MONTH, ...tokens.slice(start + 1)] : null;
}

/** `перенеси на вчера`: after the verb `на` leads to the day, while `билет на вчера` is a note. */
function ontoDay(tokens: readonly Token[], setting: Setting): readonly Token[] {
  const on = findPhrase(tokens, ["на"]);
  const led = tokens.slice(0, on).every((token) => token.kind === "mark" || leads(token));
  return on !== -1 && led && dayAt(tokens, on + 1, setting.today) !== null ? without(tokens, on, on + 1) : tokens;
}

/**
 * `11.11` alone is a day where prices have no coins, and `4.10` is an amount where they do; `05.11` is always a day.
 * A number beside it lets the day be read as one.
 */
function lonelyDay(tokens: readonly Token[], setting: Setting): readonly Token[] {
  const numbers = tokens.filter((token) => token.kind === "number");
  const [only] = numbers;
  const place = only === undefined ? -1 : tokens.indexOf(only);
  const written = /^\d{1,2}\.\d{1,2}$/.test(only?.key ?? "") && currencyWord(tokens[place + 1]) === null;
  if (numbers.length !== 1 || !written || only === undefined) return tokens;
  if (hasCoins(setting.bareCurrency) && !/^0|\.0/.test(only.key)) return tokens;
  return [...tokens.slice(0, place), companion, ...tokens.slice(place)];
}

function peelKind(tokens: readonly Token[]) {
  for (const [pattern, kind] of KINDS) {
    const place = tokens.findIndex((token) => pattern.test(token.key));
    if (place !== -1) return { kind, rest: without(tokens, place, place + 1) };
  }
  // `это зарплата` says the kind and the note at once.
  const said = tokens.filter((token) => token.kind === "word" && !leads(token));
  if (said.length === 1 && INCOME_NOUNS.has(said[0]?.key ?? "")) return { kind: "income" as const, rest: tokens };
  return { kind: undefined, rest: tokens };
}

/** An account in any form, with or without a preposition: `с наличных`, `наличные`, `картой`. */
function peelPlace(
  tokens: readonly Token[],
  setting: Setting,
): { readonly rest: readonly Token[]; readonly hit: AccountHit | null } {
  for (const [index, token] of tokens.entries()) {
    const lead = /^(?:с|со|из|на|в|по)$/.test(token.key) ? 1 : 0;
    const said = tokens[index + lead];
    // `450 евро`, `евро` and `в евро` say the currency; `с евро` is the account.
    const currency = currencyWord(said) !== null && !/^(?:с|со|из)$/.test(token.key);
    if (said?.kind !== "word" || currency || (lead === 0 && PREPOSITIONS.has(token.key))) continue;
    const hit = accountAt(tokens, index + lead, setting);
    if (hit !== null) return { rest: without(tokens, index, hit.end), hit };
  }
  return { rest: tokens, hit: null };
}

/** `евро`, `в евро`, `поменяй на евро`: the amount stays and the currency changes. */
function peelCurrency(tokens: readonly Token[]): { readonly rest: readonly Token[]; readonly currency: string | null } {
  const words = tokens.filter((token) => token.kind === "word" && !leads(token) && !/^(?:в|на)$/.test(token.key));
  const [only] = words;
  const currency = words.length === 1 ? currencyWord(only) : null;
  return currency !== null && "code" in currency
    ? { rest: [], currency: currency.code }
    : { rest: tokens, currency: null };
}

function minorFor(amount: Candidate, account: KnownAccount | null, setting: Setting): number | null {
  const minor = minorOf(amount.value, amount.currency, account?.currency ?? setting.bareCurrency);
  return minor === null || minor <= 0 ? null : minor;
}

/** `2 кофе`, `это 2 кофе` and `айфон 15` name the entry: the number is no price where prices are never so low. */
function isPartOfNote(tokens: readonly Token[], amount: Candidate, setting: Setting): boolean {
  const { currency, inWords, value } = amount;
  if (currency !== null || inWords) return false;
  const lead = Math.max(firstSaid(tokens), 0);
  const counted = { ...amount, start: amount.start - lead, end: amount.end - lead };
  if (!hasCoins(setting.bareCurrency) && countsThings(tokens.slice(lead), counted)) return true;
  const before = tokens[amount.start - 1];
  if (before?.kind !== "word" || leads(before) || value.scale > 0 || value.units >= 100n) return false;
  const isDevice = thingOf(before.key)?.group.names.some((names) => names.startsWith("техника")) === true;
  return isDevice || (!hasCoins(setting.bareCurrency) && (isLatin(before) || amount.weak));
}

/** Words around a sum that only say how it came about: `моя часть 175`, `450 по чеку`. */
const ABOUT_SUM = wordSet(
  "моя мой мое наша наш часть доля чек чеку чека целиком ровно полностью вдвоем",
  "общая общую общий полная полную итоговая итоговую вся всю стоимость вопроса",
);
/** `450 на двоих`, `450 за всех`: who shared it, not what it was. */
const SHARED_BY = /^(?:все$|всех|двоих|троих|четверых|пятерых|человек|чаев|\d)/;
/** A note does not begin with these; a sentence that does was not understood. */
const NO_NOTE = wordSet(
  "этого такого этот эта эти тот та те такой такая он она оно они мне нам вам ему ей им себе я мы ты вы",
  "когда если чтобы потому поэтому можно хочу буду будем опять снова тоже так теперь почти совсем",
);

type Named = Pick<Correction, "note" | "categoryId" | "categoryName" | "unclear">;

/** What is left names a category when one is called so, and is the new note otherwise. */
function nameChange(tokens: readonly Token[], amount: Candidate | null, setting: Setting): Named {
  const remains = remainsOf(tokens, amount);
  const all = [...remains.before, ...remains.after];
  const label = all.findIndex((token) => /^категори/.test(token.key));
  if (label !== -1) return categoryChange(all, label, setting);
  const start = all.findIndex((token, index) => {
    if (token.kind !== "word" || leads(token) || CONJUNCTIONS.has(token.key)) return false;
    // `в итоге 450`.
    return !(PREPOSITIONS.has(token.key) && leads(all[index + 1]));
  });
  if (start === -1) return {};
  const words = all.slice(start).filter((token) => token.kind === "word");
  // `счёт другой` and `карта` of nobody are not a note.
  if (words.every((token) => isAccountWord(token.key)) || words.every((token) => MONEY.has(token.key))) return {};
  const isAboutSum = (token: Token) => ABOUT_SUM.has(token.key) || PREPOSITIONS.has(token.key) || leads(token);
  if (amount !== null && words.every(isAboutSum)) return {};
  const said = all.slice(all[start - 1]?.kind === "number" ? start - 1 : start).filter(({ kind }) => kind !== "emoji");
  const named = said.filter((token) => !PREPOSITIONS.has(token.key));
  const category = categoryOf(named, setting);
  if (category !== null) return { categoryId: category.id };
  const [only] = words;
  if (words.length === 1 && only !== undefined && COLLECTIVE.has(stemOf(only.key))) {
    const filed = kindOfPurchase(only, setting);
    if (filed.categoryId !== undefined || amount === null) return filed;
  }
  const ordered = all.slice(0, start).some((token) => CHANGE.test(token.key) || /^(?:назови|описание)/.test(token.key));
  const [first, second] = words;
  if (first !== undefined && PREPOSITIONS.has(first.key) && !ordered) {
    // `450 за чай` says what it was, `450 с доставкой` and `450 на двоих` say how the sum was made up.
    const names = /^(?:за|на)$/.test(first.key) && second !== undefined && !SHARED_BY.test(second.key);
    if (!names) return amount === null ? { unclear: "not_understood" } : {};
  }
  if (NO_NOTE.has(first?.key ?? "")) return { unclear: "not_understood" };
  const isTied = ordered && /^во?$/.test(first?.key ?? "");
  const note = noteOf({ before: isTied ? said.slice(1) : said, after: [] });
  return note === "" ? {} : { note };
}

/** `не та категория` names none, and `создай категорию спорт` names what stands after the word. */
const OTHER =
  /^(?:не|та|тот|эта|нов(?:ая|ую|ой)|друг(?:ая|ую|ой)|(?:не)?(?:верн|правильн)(?:ая|ую|ой)|ошибочн(?:ая|ую)|подходит|создай|создать|сделай)$/;

function categoryChange(all: readonly Token[], label: number, setting: Setting): Named {
  const isSaid = (token: Token) =>
    token.kind !== "mark" && token.kind !== "emoji" && !leads(token) && !OTHER.test(token.key);
  const [before, after] = [all.slice(0, label), all.slice(label + 1)];
  const start = after.findIndex((token) => isSaid(token) && !PREPOSITIONS.has(token.key));
  const said = start === -1 ? [] : after.slice(start, after.map(isSaid).lastIndexOf(true) + 1);
  if (said.length === 0) {
    // `кафе категория`.
    const category = categoryOf(before.filter(isSaid), setting);
    return category === null ? { unclear: "no_category" } : { categoryId: category.id };
  }
  const category = categoryOf(said, setting);
  if (category !== null) return { categoryId: category.id };
  const name = noteOf({ before: said, after: [] }, { led: true });
  return name === "" ? { unclear: "no_category" } : { categoryName: name };
}

/** `это еда`, `обувь`: the one category such purchases belong to. */
function kindOfPurchase(word: Token, setting: Setting): Named {
  const categories = setting.categories.map(({ item }) => item);
  const id = guessCategory(word.key, { categories, notes: [] });
  return id === null ? { unclear: "no_category", categoryName: word.text } : { categoryId: id };
}
