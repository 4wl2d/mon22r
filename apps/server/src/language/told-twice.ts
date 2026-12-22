import { endOfUnitPrice } from "./amounts.js";
import { isPersonDoing, isPersonFrom, isPersonTo } from "./forms.js";
import { isCharge, saysTotal } from "./headings.js";
import { kindOf } from "./kinds.js";
import { readNumber } from "./numbers.js";
import { isBankName, type Setting } from "./setting.js";
import { isMoved, moneyOf, ONE_SUM, type Shape, timesApart } from "./shapes.js";
import { joinTokens, type Token } from "./tokens.js";
import { isTradeVerb, tellsTrade } from "./transfers.js";
import { isPastVerb, isSpendingVerb } from "./words.js";

/** The words of `списали 1760`, `это 25 евро`, `вышло 1400`: the same purchase in other words. */
const SAYS_AGAIN = /^(?:списан[оаы]?|снят[оаы]?|это|то|есть|или|итого|всего|примерно|выходит|получилось|по|курсу)$/;
/** `моя доля 1500`, `моё 1500`, `с меня 1500`, `я 1500`. */
const MY_SHARE =
  /^(?:а |и |но )?(?:мо(?:я|ю|е|и|его|их)(?: (?:дол[яю]|часть|половин[ау]|треть|четверть))?|(?:с|на|за) меня|за себя|мне|я)$/;
/** `я заплатил 1500`: of `ужин 4500` that much was paid, whoever paid the rest. */
const I_PAID = /^(?:а |и |но )?(?:я )?(?:(?:за|о)платил|отдал|внес|внесл|скинул)(?:а|ась|ся)?(?: за себя)?$/;
/** `по 1500`, `с человека 1500`, `скинулись по 1500`. */
const EACH =
  /^(?:(?:скинулись|вышло|получилось|(?:за)?платили) )?(?:по|кажд(?:ый|ому)(?: по)?|(?:по )?(?:со?|на) (?:каждого|человека|носа?))$/;
/** `сбер списал 1530`, `банк снял 1530`, `с меня взяли 1530`. */
const CHARGED_BY = /^(?:банк|с|меня)$/;
/** With a word such as `списали` the second sum is the same purchase even at a rough rate. */
const FARTHEST = 4;
/** `на троих`, `на 3 человек`, `с друзьями`, `скинулись`. */
const FOR_PEOPLE =
  /^(?:скинулись|(?:дво|тро|четвер|пятер|шестер)(?:их|ых|ым|ыми)|в(?:дво|тро)ем|в(?:четвер|пятер|шестер)ом|человек.*|друз.*|коллег.*)$/;

/**
 * An entry that says one purchase twice, as one text with one amount. Null when the second part is a purchase of its
 * own. What was paid goes after `=`, and the other number stays in the note.
 */
export function toldTwice(first: Shape, second: Shape, setting: Setting): string | null {
  if (first.amount === null || second.amount === null || first.tokens.some((token) => token.key === "=")) return null;
  const isSame = moneyOf(first) === moneyOf(second);
  // `ужин 45 евро, моя доля 15`: a bare price of a part is in the same money.
  const share = `${amountOf(second)} ${isSame ? "" : (first.amount.currency ?? "")}`.trim();
  if (isSame || second.amount.currency === null) {
    if (isMyShare(first, second)) {
      // `моё` and `я заплатил` add nothing to the name.
      const isNaming = second.said.length > 1 && !second.said.some((token) => isSpendingVerb(token.key));
      return withAmount(first, isNaming ? `, ${wordsOf(second)}` : "", share);
    }
    if (EACH.test(keysOf(second)) && second.size < first.size) {
      const isSplit = [...first.said, ...second.said].some((token) => FOR_PEOPLE.test(token.key));
      if (isSplit) return withAmount(first, "", share);
      // `билеты 3600, по 1200`.
      const times = first.size / second.size;
      if (Number.isInteger(times) && times < 20) {
        return withAmount(first, `, ${joinTokens(second.tokens)}`, amountOf(first));
      }
    }
  }
  if (!isSame) return inOtherMoney(first, second, setting);
  return paysForAll(first, second) ? `${joinTokens(first.tokens)} = ${amountOf(second)}` : null;
}

/** `куртка 10000, со скидкой 8000`: the second price is what was paid. */
export function atLowerPrice(first: Shape, second: Shape): string | null {
  const isDiscount = second.said.map(({ key }) => key).join(" ") === "со скидкой";
  const isLower = second.size < first.size && moneyOf(first) === moneyOf(second);
  return isDiscount && isLower ? withAmount(first, "", amountOf(second)) : null;
}

/** `фигма 15 евро, списали 1760 динаров`, `ужин 2900 динаров это 25 евро`: written down in the usual money. */
function inOtherMoney(first: Shape, second: Shape, setting: Setting): string | null {
  const isAlone = second.said.length === 0;
  if (timesApart(first, second) > (isAlone ? ONE_SUM : FARTHEST)) return null;
  // `получил 100 евро, отдал 11700` is an exchange, and its verbs tell which way it went.
  const said = [...first.said, ...second.said].filter((token) => ![...first.payer, ...second.payer].includes(token));
  if (said.every(isTradeVerb) && tellsTrade(said)) return `${joinTokens(first.tokens)}, ${joinTokens(second.tokens)}`;
  if (!first.named || first.sends || first.tokens.some(isMoved)) return null;
  const [isUsual, isUsualToo] = [first, second].map((shape) => moneyOf(shape) === setting.bareCurrency);
  // `обед 1400 динар, 12 евро`, while `обед 900, 5 евро` does not say what the euros were for.
  if (isAlone && (first.amount?.currency == null || isUsual === isUsualToo)) return null;
  const isCharged = second.said.some((token) => isCharge(token.key));
  const saysAgain = (token: Token) =>
    SAYS_AGAIN.test(token.key) ||
    isSpendingVerb(token.key) ||
    isCharge(token.key) ||
    second.payer.includes(token) ||
    (isCharged && (CHARGED_BY.test(token.key) || isBankName(token.key)));
  if (!second.said.every(saysAgain)) return null;
  const [kept, told] = isUsual === true ? [first, second] : [second, first];
  const code = kept?.amount?.currency === null ? (setting.bareCurrency ?? "") : "";
  return withAmount(
    first,
    ` ${amountOf(told)} ${joinTokens(second.payer)}`.trimEnd(),
    `${amountOf(kept)} ${code}`.trim(),
  );
}

/**
 * `бензин по 190, залил на 5000`, `сыр 1200 за кило, взяла 400 г на 480`: the price of one, then what was paid. With
 * a count, as in `2 билета по 600`, the first one is paid.
 */
function paysForAll({ undated, paid }: Shape, second: Shape): boolean {
  const start = undated.findIndex((token) => token.index === paid[0]?.index);
  const price = { start, end: start + paid.length };
  const end = endOfUnitPrice(undated, price);
  if (end === null) return false;
  // `помидоры 220 за кг, 440`, `сыр по 1200, итого 480`.
  if (second.said.length === 0) return second.named ? second.undated.some(saysTotal) : end > price.end;
  return second.said.every((token) => {
    if (UNITS.test(token.key) || token.key === "на" || readNumber([token], 0) !== null) return true;
    return (isSpendingVerb(token.key) || isPastVerb(token.key)) && !BESIDES.test(token.key);
  });
}
const UNITS =
  /^(?:к?г|гр|кило|(?:кило)?грамм(?:а|ов)?|м?л|литр(?:а|ов)?|м|метр(?:а|ов)?|шт|штук[аи]?|пачк[аиу]|пачек|бутылк[аиу]|бутылок)$/;
/** `вернули 200`, `доплатил 100`: other money than the price of all. */
const BESIDES = /^(?:верну|возвра|доплат|добав|остав|остал|сэконом|скину|накину)/;

/** `ужин на троих 4500, моя доля 1500`, `ужин 4500, я заплатил 1500`. */
function isMyShare(first: Shape, second: Shape): boolean {
  if (second.size >= first.size) return false;
  const words = keysOf(second);
  if (MY_SHARE.test(words)) return true;
  // `снял 5000, заплатил 1500` and `дал Пете 5000, отдал 1500` are apart.
  const isThing = first.said.some((token) => !isSpendingVerb(token.key)) && !first.sends && !first.tokens.some(isMoved);
  const isPerson = first.said.some((token) => isPersonTo(token) || isPersonFrom(token) || isPersonDoing(token));
  return I_PAID.test(words) && isThing && !isPerson && kindOf(first.tokens).type === "expense";
}

/** All the words of a part besides its amount and its day. */
function keysOf({ undated, paid }: Shape): string {
  const words = undated.filter((token) => token.kind === "word" && !paid.includes(token));
  return words.map((token) => token.key).join(" ");
}

/** The words of an entry with another amount after them. */
function withAmount(shape: Shape, more: string, amount: string): string {
  const words = joinTokens(shape.tokens.filter((token) => !shape.paid.includes(token)));
  return `${words}${more} = ${amount}`;
}

function wordsOf({ tokens, paid }: Shape): string {
  return joinTokens(tokens.filter((token) => !paid.includes(token)));
}

function amountOf({ paid }: Shape): string {
  return joinTokens(paid);
}
