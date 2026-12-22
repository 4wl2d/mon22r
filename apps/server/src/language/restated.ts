import { scanAmounts } from "./amounts.js";
import { EXTRA } from "./differences.js";
import { thingsIn } from "./goods.js";
import { onlyParts, partsIn } from "./mending.js";
import { categoryOf, type Setting } from "./setting.js";
import { joinTokens, type Token, without } from "./tokens.js";
import { wordSet } from "./words.js";

/**
 * Words about an entry that was just written, which are an entry of their own without one: `с чаевыми 400`, `кофе
 * стоил 450`, `такси было вчера`, `это был чай`.
 */
export type Restated = {
  /** What is new, to be read like a reply. */
  readonly tokens: readonly Token[];
  /** What the entry is called, and nothing when it is the latest one. */
  readonly about: readonly Token[];
  /**
   * The new sum beside the old one: `с чаевыми 400` is more, `со скидкой 300` is less, and `это чай 350` is about the
   * entry only when it is the same.
   */
  readonly sum: "any" | "more" | "less" | "same";
  /** `это чай 350` has a new name for the entry, and `* чай 350` only names it. */
  readonly renames?: true;
  /** `на тинькофф` is about money that has come. After a purchase it is something else. */
  readonly came?: true;
  /** What to send when it was meant as a new entry. */
  readonly line: string | null;
};

export function restatedIn(tokens: readonly Token[], setting: Setting): Restated | null {
  if (tokens.some(({ key }) => key === "?")) return null;
  return (
    pricedAgain(tokens, setting) ??
    repriced(tokens, setting) ??
    renamedIn(tokens, setting) ??
    arrivedAt(tokens, setting) ??
    placedAgain(tokens, setting) ??
    pricedAt(tokens, setting) ??
    markedIn(tokens, setting) ??
    filedIn(tokens, setting)
  );
}

/** Words that say what something came to. */
const STATES =
  /^(?:оказал(?:ось|ся|ась|ись)|оказывается|вышл[аои]|вышел|получил(?:ось|ся|ась|ись)|получается|выходит|сумма|стоимость|цен[ае]|чеку|итоге|деле|стоил[аои]?|стоит|обош(?:ел|л[аои])с[яь])$/;
const WAS = /^был[аои]?$/;
const INCLUDES = /^(?:со?|включая|считая|учетом)$/;
const DISCOUNT = /^скидк/;
/** `моя половина 2800`. */
const MINE = /^(?:мо[йя]|наша?)$/;
const SHARE = /^(?:половина|часть|доля|треть)$/;
const AROUND_PRICE = wordSet(
  "по в на за это там тут что вместе общая итоговая реально фактически все-таки же уже а и но дороже дешевле",
);

/** `оказалось 450`, `с чаевыми 400 наличными`, `по чеку 450`, `а кофе стоил 450`, `пицца с доставкой 1100`. */
function pricedAgain(tokens: readonly Token[], setting: Setting): Restated | null {
  const [amount, other] = scanAmounts(tokens, setting.held);
  if (amount === undefined || other !== undefined || amount.unknownCurrency || amount.sign !== null) return null;
  const after = tokens.slice(amount.end);
  const accounts = partsIn(after, setting).filter(({ side }) => side === "from");
  const isPaid = (_: Token, index: number) => accounts.some(({ start, end }) => index >= start && index < end);
  const price = [...tokens.slice(amount.start, amount.end), ...after.filter(isPaid)];
  const rest = after.filter((token, index) => !isPaid(token, index));
  const words = [...tokens.slice(0, amount.start), ...rest].filter(({ kind }) => kind !== "mark");
  const isAround = words.map(
    ({ key }) =>
      [STATES, WAS, INCLUDES, EXTRA, DISCOUNT, MINE, SHARE].some((pattern) => pattern.test(key)) ||
      AROUND_PRICE.has(key),
  );
  const [first, end] = [Math.max(isAround.indexOf(false), 0), isAround.lastIndexOf(false) + 1];
  const [name, around] = [words.slice(first, end), [...words.slice(0, first), ...words.slice(end)]];
  const has = (pattern: RegExp, among = around) => among.some(({ key }) => pattern.test(key));
  const sum =
    has(EXTRA) && has(INCLUDES)
      ? "more"
      : (has(DISCOUNT) && has(INCLUDES)) || (has(MINE) && has(SHARE))
        ? "less"
        : // `кофе был 450` and `450 было`, while `был кофе 450` may be one more.
          has(STATES) || has(WAS, words.slice(end))
          ? "any"
          : null;
  return sum === null ? null : { tokens: price, about: name, sum, line: joinTokens([...name, ...price]) };
}

/** `было 350, стало 450`, `кофе был 350, стал 450`. */
function repriced(tokens: readonly Token[], setting: Setting): Restated | null {
  const words = tokens.filter(({ key, kind }) => kind !== "mark" && key !== "а" && !STATES.test(key));
  const was = words.findIndex(({ key }) => WAS.test(key));
  const became = words.findIndex(({ key }) => /^(?:стал[аои]?|теперь)$/.test(key));
  if (was === -1 || became < was) return null;
  const [name, old, price] = [words.slice(0, was), words.slice(was + 1, became), words.slice(became + 1)];
  const areSums = [old, price].every((sum) => onlyParts(sum, setting)?.join() === "amount");
  return areSums ? { tokens: price, about: [...name, ...old], sum: "any", line: null } : null;
}

/** `это чай`, `это был чай`, `это был чай за 350`. */
function renamedIn(tokens: readonly Token[], setting: Setting): Restated | null {
  const [first, second] = tokens;
  if (first?.key !== "это") return null;
  const said = tokens.slice(WAS.test(second?.key ?? "") ? 2 : 1);
  const [price] = scanAmounts(said, setting.held);
  const start = price?.start ?? said.length;
  const name = said.slice(0, said[start - 1]?.key === "за" ? start - 1 : start);
  const isThing = name.every(({ kind }) => kind === "word") && thingsIn(name.map(({ key }) => key)).length > 0;
  if (!isThing || (price !== undefined && price.end < said.length)) return null;
  const words = [...name, ...said.slice(start)];
  const line = price === undefined ? null : joinTokens(words);
  return { tokens: words, about: [], sum: line === null ? "any" : "same", renames: true, line };
}

/** Said of the paying itself: `за такси платил наличными`, `оплата налом`. `Снял с карты` moves money. */
const PAID = /^(?:(?:за|о|у)?плат(?:ил[аи]?|а)|расплатил(?:ся|[аи]сь)|купил[аи]?|отдал[аи]?)$/;

/**
 * `такси было вчера`, `а такси наличными`: the entry of this name, and not one more that lacks its sum. `картой` and
 * `платил картой` are about the latest entry, while `вчера` asks to see that day.
 */
function placedAgain(tokens: readonly Token[], setting: Setting): Restated | null {
  const isSaid = ({ key, kind }: Token) => kind !== "mark" && !WAS.test(key) && !PAID.test(key);
  const all = tokens.filter(isSaid);
  const words = all.slice(
    Math.max(
      all.findIndex(({ key }) => !/^(?:а|и|но|я|мы|это|за)$/.test(key)),
      0,
    ),
  );
  const parts = partsIn(words, setting);
  const start = parts[0]?.start ?? 0;
  const [name, said] = [words.slice(0, start), words.slice(start)];
  const isPlace = start > 0 ? name.every(({ kind }) => kind === "word") : parts.some(({ side }) => side === "from");
  if (!isPlace || onlyParts(said, setting)?.includes("amount") !== false) return null;
  return { tokens: said, about: name, sum: "any", line: null };
}

const CAME =
  /^(?:приш(?:ел|л[аои])|упал[аои]?|поступил[аои]?|прилетел[аои]?|зачисл(?:ил[аи]|ен[аоы]?)|получил[аи]?|перевел[аи]|деньги)$/;

/** `на тинькофф`, `пришла вчера на наличные`, `зарплата пришла на тинькофф`: where the income has gone. */
function arrivedAt(tokens: readonly Token[], setting: Setting): Restated | null {
  const words = tokens.filter(({ key, kind }) => kind !== "mark" && !WAS.test(key) && !CAME.test(key) && key !== "это");
  const parts = partsIn(words, setting);
  const start = parts[0]?.start ?? words.length;
  const [name, said] = [words.slice(0, start), words.slice(start)];
  const hasCome = tokens.some(({ key }) => CAME.test(key));
  // `получил наличными` names the place as well, unlike `пришло с карты`.
  const isFrom = !hasCome || said.some(({ key }) => /^(?:со?|из)$/.test(key));
  const isInto = parts.some(({ kind, side }) => kind === "account" && (side !== "from" || !isFrom));
  // `кофе на наличные` says nothing about an income.
  const isNamed = name.length > 0 && name.every(({ kind }) => kind === "word");
  if (!isInto || !(start === 0 || (isNamed && hasCome))) return null;
  if (onlyParts(said, setting)?.includes("amount") !== false) return null;
  return { tokens: said, about: name, sum: "any", came: true, line: null };
}

/** `350 было вчера`, `800 было картой`: the entry with this sum. */
function pricedAt(tokens: readonly Token[], setting: Setting): Restated | null {
  const was = tokens.findIndex(({ key }) => WAS.test(key));
  const [about, said] = [tokens.slice(0, Math.max(was, 0)), tokens.slice(was + 1)];
  const isPriced = onlyParts(about, setting)?.join() === "amount";
  const isPlace = said.length > 0 && onlyParts(said, setting)?.includes("amount") === false;
  return isPriced && isPlace ? { tokens: said, about, sum: "any", line: null } : null;
}

/** `* 450`, `кофе *450`, `блин, 450`: marked the way people mark what they got wrong. `* кофе 90` may be in a list. */
function markedIn(tokens: readonly Token[], setting: Setting): Restated | null {
  const star = tokens.findIndex(({ key }) => key === "*");
  const isSworn = /^(?:блин|черт)$/.test(tokens[0]?.key ?? "") && tokens[1]?.key === ",";
  const said = isSworn ? tokens.slice(2) : star === -1 ? [] : without(tokens, star, star + 1);
  // `2 * 150`.
  const isProduct = tokens[star - 1]?.kind === "number" && tokens[star + 1]?.kind === "number";
  if (isProduct || said.some(({ key }) => key === "*") || scanAmounts(said, setting.held).length !== 1) return null;
  return { tokens: said, about: [], sum: "any", line: joinTokens(said) };
}

/** `в подарки`: the category of the latest entry. `В кафе` may as well say where something was bought. */
function filedIn([lead, ...name]: readonly Token[], setting: Setting): Restated | null {
  const category = /^во?$/.test(lead?.key ?? "") ? categoryOf(name, setting) : null;
  const said = joinTokens(name).toLowerCase();
  if (category === null || PLACE.test(said)) return null;
  const isInto = [said, said.replace(/у$/, "а")].includes(category.name.toLowerCase());
  return isInto ? { tokens: name, about: [], sum: "any", line: null } : null;
}
/** These words have one form for `куда` and `где`. */
const PLACE = /^(?:кафе|кино|метро)$/;
