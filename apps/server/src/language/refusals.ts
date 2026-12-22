import type { UnclearPhrase } from "../intents.js";
import type { Candidate } from "./amounts.js";
import { isVerb } from "./clauses.js";
import { currencyWord } from "./currencies.js";
import { compare, whole } from "./decimals.js";
import type { Line } from "./entries.js";
import { isPersonDoing, isPersonFrom, isPersonTo } from "./forms.js";
import { isDoneBySomebody } from "./kinds.js";
import { findPhrase, hasWord, joinTokens, type Token } from "./tokens.js";
import { HOUSEHOLD, INCOME_NOUNS, INCOME_VERBS, isSpendingVerb, PREPOSITIONS, wordSet } from "./words.js";

/**
 * Text with a number that is no entry: money that did not move, a question, and what was pasted into the wrong chat.
 * A hint costs the person a second message, a wrong entry costs a wrong balance.
 */
export function readRefusal(line: Line): UnclearPhrase | null {
  const { tokens, around } = line;
  if (isPaidByOther(tokens)) return { type: "unclear", reason: "paid_by_other" };
  // `Расходы:` above says which way as well as `Доходы:` does.
  if (!("income" in around) && goesEitherWay(tokens)) return { type: "unclear", reason: "either_way" };
  if (isOffer(tokens))
    return { type: "unclear", reason: /^скидк/.test(tokens[0]?.key ?? "") ? "not_paid" : "not_understood" };
  const isNoEntry = [isReward, isUsual, isUnreal, isWithheld, isAsked, isPasted, isPromoCode, isAddress].some((says) =>
    says(tokens),
  );
  return isNoEntry ? { type: "unclear", reason: "not_understood" } : null;
}

/**
 * `Лена заплатила за меня 900`, `обед 900, за меня заплатила Лена`. `муж заплатил за меня` spent the money of the
 * family, and in `Лена заплатила за меня 900, вернул ей` it was given back.
 */
function isPaidByOther(tokens: readonly Token[]): boolean {
  if (hasWord(tokens, HOUSEHOLD) || tokens.some(({ key }) => /^(?:верну|возвра|отда|переве|скину)/.test(key)))
    return false;
  return betweenMarks(tokens).some((clause) => {
    const verb = clause.findIndex(({ key }) => /^(?:(?:за|о|у)?плати|внес)/.test(key));
    const isForMe = findPhrase(clause, ["за", "меня"]) !== -1;
    if (verb === -1 || !(isForMe || findPhrase(clause, ["за", "нас"]) !== -1)) return false;
    return isDoneBySomebody(clause, verb) || (isForMe && /ли$/.test(clause[verb]?.key ?? ""));
  });
}

/** `алименты 15000`. `алименты от Саши`, `алименты сыну`, `заплатил алименты`, `-15000 алименты` say which way. */
function goesEitherWay(tokens: readonly Token[]): boolean {
  if (!tokens.some(({ key }) => key === "алименты") || !tokens.some(isNumber)) return false;
  const isPerson = (token: Token) => isPersonTo(token) || isPersonFrom(token) || isPersonDoing(token);
  // The dash in `алименты - 15000` is no sign.
  const isSign = ({ key }: Token, index: number) => /^[+-]$/.test(key) && tokens[index + 1]?.spaced === false;
  return !tokens.some(
    (token, index) => isVerb(token) || isPerson(token) || isSign(token, index) || /^(?:от|плюс|минус)$/.test(token.key),
  );
}

const PART_OF = [["из", "них"], ["из", "этого"], ["из", "которых"], ["в", "том", "числе"], ["включая"]];

/**
 * `из них алкоголь 1200`, `там был сыр на 300`: a part of what was written just before. `Из них потратил 1200` is money
 * of its own, and so is a transfer, which is read earlier.
 */
export function readPart({ tokens }: Line): UnclearPhrase | null {
  if (!tokens.some(isNumber) || tokens.some(({ key }) => isSpendingVerb(key))) return null;
  const [first, second] = tokens;
  const isOnPrice = tokens[tokens.findIndex(isNumber) - 1]?.key === "на";
  const isThere = /^(?:там|тут)$/.test(first?.key ?? "") && /^был[аои]?$/.test(second?.key ?? "") && isOnPrice;
  return isThere || PART_OF.some((phrase) => findPhrase(tokens, phrase) === 0)
    ? { type: "unclear", reason: "part" }
    : null;
}

/** `начислили 50 баллов за покупку 1240`: the points came, not the money. */
function isReward(tokens: readonly Token[]): boolean {
  const isPoints = tokens.some((token) => /^(?:балл(?:а|ов)?|бонус(?:а|ов))$/.test(token.key));
  return isPoints && tokens.some((token) => /^(?:начисл|зачисл|накопил|получил)/.test(token.key));
}

/** `зарабатываю 120000`, `получаю 120000`: how much it usually is, while `получаю посылку 3400` was paid. */
function isUsual(tokens: readonly Token[]): boolean {
  const isEarning = ({ key }: Token) => /^зарабатыва(?:ю|ем|ет|ют)$/.test(key);
  if (betweenMarks(tokens).some((clause) => clause.some(isEarning) && clause.some(isNumber))) return true;
  const [first, ...others] = tokens.filter((token) => isWord(token) && currencyWord(token) === null);
  return /^получа(?:ю|ем)$/.test(first?.key ?? "") && others.length === 0;
}

/** Verbs of money in every form, as they stand after `не`. The verbs of spending are known by themselves. */
const MOVES =
  /^(?:верн|возвра[тщ]|приш|прид|дош|прош|поступ|получ|зачисл|начисл|прода|заработ|выигра|переве|скину|кину|присла|отда|выда|да(?:л[аи]?|ет|ют)$|одолж|занял|взя|возьм|снял|сним|полож|пополн|отправ|(?:за|вы|о)?пла[тч]|потрат|куп|покуп|заказ|списа)/;
/** What a person only had in mind, when paying follows: `хотел купить`, `забыл оплатить`. */
const MEANT = /^(?:хоте|хоч|собира|планир|дума|мечта|передума|отказа|забы)/;
const PAYING =
  /^(?:купить|покупать|взять|брать|заказать|оплатить|платить|заплатить|потратить|тратить|отдать|вернуть|перевести|положить|снять|занять|одолжить|продать|получить)$/;
/** `Петя обещал 5000, но не вернул`: the words after the comma are still about the same money. */
const GOES_ON = /^(?:но|не|а|и|пока|еще|так)$/;

/** `не купил кофе 350`, `зп не пришла`, `купил бы велик за 20000`, `если куплю`: nothing has moved. */
export function isUnreal(tokens: readonly Token[]): boolean {
  // `450, а не 350` corrects an entry: only a reply says which one.
  if (tokens.some((token, index) => token.key === "не" && tokens[index + 1]?.kind === "number")) return true;
  const clauses = betweenMarks(tokens);
  const [first] = tokens;
  return clauses.some((clause, index) => {
    if (!isUndone(clause) && !(index === 0 && first?.key === "если")) return false;
    const tied = clause.some(isNumber) || (index > 0 && GOES_ON.test(clause[0]?.key ?? ""));
    // `не успел сдать, такси 500`: the entry is in the other part.
    return tied || !clauses.some((other) => other !== clause && other.some(isNumber) && other.some(isWord));
  });
}

function isUndone(clause: readonly Token[]): boolean {
  if (clause.some((token) => token.key === "бы")) return true;
  const paying = clause.findIndex((token) => PAYING.test(token.key));
  return clause.some((token, index) => {
    if (MEANT.test(token.key)) return paying > index;
    const next = clause[index + 1]?.key ?? "";
    // `буду получать`, while `буду в 7` is told by its number.
    if (/^буд(?:у|ем|ет|ут)$/.test(token.key) && /[аеиоуыя]ть(?:ся)?$/.test(next)) return true;
    // `зарплаты пока нет`, while `нет, зарплата` answers something.
    if (token.key === "нет") return hasWord(clause.slice(0, index), INCOME_NOUNS);
    if (token.key !== "не") return false;
    // `премии не было`, while `кофе 350, сдачи не было` is an entry.
    if (/^б(?:уд(?:ет|ут)|ыл[аои]?)$/.test(next)) return hasWord(clause, INCOME_NOUNS);
    // `не стал покупать`, `не смог оплатить`, `не буду брать`.
    return isSpendingVerb(next) || MOVES.test(next) || paying > index;
  });
}

const LATE = /^(?:задерж(?:а|ив)|перенес|перенос|отложили$)/;
const TAKEN_AWAY = /^(?:отмен|лиши|недоплат|недода|уреза|срезал|зажал)/;
const SENT = /^(?:деньги|денег|выплат[аыу]|перевод|оплат[аыу])$/;

/** `зарплату задержали 120000`, `лишили премии 30000`. `рейс задержали, кофе 350` is about something else. */
function isWithheld(tokens: readonly Token[]): boolean {
  const clauses = betweenMarks(tokens);
  // `отложили с зарплаты 20000` saved a part of it.
  const isPay = (clause: readonly Token[]) =>
    clause.some(({ key }, index) => INCOME_NOUNS.has(key) && !PREPOSITIONS.has(clause[index - 1]?.key ?? ""));
  return clauses.some((clause) => {
    const verb = clause.find(
      ({ key }, index) => (LATE.test(key) || TAKEN_AWAY.test(key)) && clause[index - 1]?.key !== "не",
    );
    if (verb === undefined || hasWord(clause, INCOME_VERBS)) return false;
    const named = isPay(clause) || (LATE.test(verb.key) && clause.some((token) => SENT.test(token.key)));
    if (clause.some(isNumber)) return named || isPay(tokens);
    const priced = clauses.filter((other) => other.some(isNumber) && other.some(isWord));
    // `зарплату задержали, такси 500` has an entry, `зарплата 120000, задержали` has none.
    return named ? priced.length === 0 : LATE.test(clause[0]?.key ?? "") && priced.some(isPay);
  });
}

/** The marks themselves are left out, and `и` or a verb begins nothing new. */
function betweenMarks(tokens: readonly Token[]): readonly (readonly Token[])[] {
  const clauses: Token[][] = [[]];
  for (const token of tokens) {
    if (/^[,.;!?]$/.test(token.key)) clauses.push([]);
    else clauses.at(-1)?.push(token);
  }
  return clauses.filter((clause) => clause.length > 0);
}

const isNumber = (token: Token) => token.kind === "number";
const isWord = (token: Token) => token.kind === "word";

/** `купить телефон за 45000?`, `стоит ли купить`, `ты записал кофе 350`, while `записал сына на плавание` is an entry. */
function isAsked(tokens: readonly Token[]): boolean {
  const last = tokens.filter((token) => token.kind !== "emoji").at(-1);
  if (last?.key === "?" || hasWord(tokens, WHETHER)) return true;
  return tokens.some(
    (token, index) => /^записал[аи]?$/.test(token.key) && /^(?:ты|вы|бот|уже)$/.test(tokens[index - 1]?.key ?? ""),
  );
}

const WHETHER = wordSet("ли");
/** An advertisement or a notice. Somebody who has sold it says `продал`. */
const NOTICE = wordSet("продам продаю продаем продается продаются сдам сдается сдаются поздравляем поздравляю");

/** `Скидка 20% на всё до 15 ноября`, `Распродажа до 20 ноября`, while `распродажа` alone lacks its price. */
const OFFER = /^(?:скидк[аи]|распродаж[аи]|акци[яи]|к[эе]шб[эе]к)$/;
const RATE_OR_TERM = /\d+ ?%|(?:^| )до \d{1,2}(?= \p{L})/giu;

function isOffer(tokens: readonly Token[]): boolean {
  const text = OFFER.test(tokens[0]?.key ?? "") ? joinTokens(tokens) : "";
  const rest = text.replace(RATE_OR_TERM, "");
  return rest !== text && !/\d/.test(rest);
}

function isPasted(tokens: readonly Token[]): boolean {
  return hasWord(tokens, NOTICE) || findPhrase(tokens, ["вы", "выиграли"]) !== -1;
}

/** `промокод КОФЕ20`, `купон ЛЕТО500`, while `купон на массаж 2000` was bought. */
function isPromoCode([word, , number]: readonly Token[]): boolean {
  if (word?.key === "промокод") return true;
  return word?.key === "купон" && number?.kind === "number" && !number.spaced;
}

const STREET = /^(?:ул|улица|пр-т|просп|проспект|пер|переулок|наб|набережная|бульвар|шоссе)$/;

const CITY = /^\d{5,6},? \p{Lu}\p{Ll}[\p{L} -]*$/u;
const HOUSE = /^\p{Lu}\p{Ll}[\p{L}. -]* \d{1,3}\p{L}?$/u;

/** `ул. Ленина, 15`, `Кнеза Милоша 12, 11000 Београд`: the numbers are a house and a postcode. */
export function isAddress(tokens: readonly Token[]): boolean {
  if (tokens.some((token) => currencyWord(token) !== null)) return false;
  if (STREET.test(tokens[0]?.key ?? "")) return true;
  const parts = tokens.length > LONGEST_ADDRESS ? [] : joinTokens(tokens).split(", ");
  return parts.length > 1 && parts.some((part) => CITY.test(part)) && parts.some((part) => HOUSE.test(part));
}

const LONGEST_ADDRESS = 20;

const SECRET = /^(?:(?:пин-)?код|пароль|пин|pin|code|kod|otp)$/;

/** `заказ №12345`, `школа №5`: the number is a name. */
export function isNumbered(words: readonly Token[], amount: Candidate): boolean {
  return words[amount.start - 1]?.key === "№" && amount.currency === null;
}

/** Whether the number was said about something else than a price. `words` are those of the entry with the amount. */
export function isNoPrice(words: readonly Token[], amount: Candidate): boolean {
  if (amount.currency !== null) return isBound(words, amount);
  const before = words.slice(0, amount.start).filter((token) => !/^[:-]$/.test(token.key));
  const last = before.at(-1)?.key ?? "";
  const isUnder = (limit: number) => compare(amount.value, whole(limit)) < 0;
  // `601234567` is a phone without its zero.
  if (/^\d{9,12}$/.test(words[amount.start]?.key ?? "") && !/000$/.test(words[amount.start]?.key ?? "")) return true;
  // `код 4821`, while `код 500` may be a note.
  if (SECRET.test(last) && !isUnder(1000)) return true;
  // `буду в 7`, `встреча в 15`, while `обошлось в 15` is a price.
  if (last === "в" && isUnder(25) && !before.some((token) => isSpendingVerb(token.key))) return true;
  // `сэкономил 3000`.
  if (/^(?:экономия|сэкономил[аи]?)$/.test(last)) return true;
  // `у меня 2 кота`.
  const isCount = isUnder(20) && words[amount.end]?.kind === "word" && before.length === 2;
  return (isCount && before[0]?.key === "у") || isBound(words, amount);
}

/** `повысили до 30000`, `скидка от 5000`: how far the price goes, not what was paid. */
function isBound(words: readonly Token[], amount: Candidate): boolean {
  return /^(?:до|от)$/.test(words[amount.start - 1]?.key ?? "");
}
