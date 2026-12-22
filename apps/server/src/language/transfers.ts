import type { KnownAccount, Reading, TransferPhrase, UnclearPhrase } from "../intents.js";
import { type Candidate, minorOf, scanAmounts } from "./amounts.js";
import { currencyWord, hasCoins, isCounted, priceLevel } from "./currencies.js";
import { monthOf, peelDay } from "./dates.js";
import { compare, divide, multiply, toMinor, whole } from "./decimals.js";
import { entryDay, type Line, readEntry, unclear } from "./entries.js";
import { isAccountWord, isPersonDoing, isPersonFrom, isPersonTo, isPlaceForm, looksLikeAdjective } from "./forms.js";
import { isKnownThing } from "./goods.js";
import { isIncoming, withoutScene } from "./kinds.js";
import { tidy } from "./note.js";
import { readNumber } from "./numbers.js";
import {
  type AccountHit,
  accountAt,
  anyCard,
  CASH_NAME,
  categoryOf,
  hitOf,
  instantOf,
  isAnyAccount,
  isBankName,
  isByMeans,
  isCash,
  isCashHit,
  isCashWord,
  isCreditWord,
  isPaidWith,
  MINE,
  nameOf,
  type Setting,
  settleAccount,
} from "./setting.js";
import { sizeOf } from "./shapes.js";
import {
  findPhrase,
  followsPrevious,
  hasWord,
  isLatin,
  joinTokens,
  THOUSANDS,
  type Token,
  tokenize,
  without,
} from "./tokens.js";
import { CONJUNCTIONS, DEBTS, FILLERS, INCOME_NOUNS, isSpendingVerb, MONEY, PREPOSITIONS, TO_ME } from "./words.js";

/**
 * Money moved between the person's own accounts. A move needs a destination: an account that was named, cash for
 * `снял`, or the other currency of an exchange. Without one, and whenever a person is named, it is not a transfer.
 */

type Side = {
  readonly hit: AccountHit | null;
  /** As written: everything after the preposition. */
  readonly said: readonly Token[];
};
type Route = {
  readonly source: Side | null;
  readonly destination: Side | null;
  /** Words that are neither an account nor a number. */
  readonly spare: readonly Token[];
  readonly amounts: readonly Candidate[];
  readonly tokens: readonly Token[];
};

/** Whether a word says that money was moved: `перекинул`, `отложил`, `снял`. */
export function isMovingWord(key: string): boolean {
  return VERBS.some(({ pattern }) => pattern.test(key));
}

/** How a verb moves money. `unknown` says what a destination nobody knows means: another account, or a purchase. */
const VERBS: readonly { readonly pattern: RegExp; readonly how: How; readonly unknown: "account" | "purchase" }[] = [
  { pattern: /^(?:перевод|переве(?:л|ла|ли|сти|ди)|перевожу|переводим)$/, how: "move", unknown: "account" },
  {
    pattern: /^(?:(?:перекинул|перебросил|переложил|перегнал)[аи]?|перекинь|перебрось)$/,
    how: "move",
    unknown: "account",
  },
  // Money put aside for a purpose has not been spent, whatever the purpose is called.
  { pattern: /^(?:отложил[аи]?|откладыва(?:ю|ем)|отложи|коп(?:лю|им))$/, how: "save", unknown: "account" },
  {
    pattern: /^(?:(?:скинул|(?:за|до)?кинул|забросил|отправил|убрал|спрятал)[аи]?|скинь|закинь|(?:за|с)?кидываю)$/,
    how: "move",
    unknown: "purchase",
  },
  {
    pattern: /^(?:положил[аи]?|положи|внес|внесла|внесли|клад(?:у|ем)|вношу|вносим)$/,
    how: "deposit",
    unknown: "purchase",
  },
  { pattern: /^(?:пополнил[аи]?|пополни|пополнение|пополня(?:ю|ем))$/, how: "move", unknown: "purchase" },
  {
    pattern: /^(?:снял[аи]?|сними|снятие|выдача|обналичил[аи]?|обнал|снима(?:ю|ем))$/,
    how: "withdraw",
    unknown: "purchase",
  },
  { pattern: /^(?:(?:достал|вытащил|вынул|забрал)[аи]?)$/, how: "fetch", unknown: "purchase" },
  { pattern: /^(?:вывел[аи]?|вывести|выведи|вывод|вывожу|выводим)$/, how: "transferOut", unknown: "account" },
  {
    pattern: /^(?:(?:(?:об|по|раз|с)?менял|с?конвертировал)[аи]?|обмен|обменяй|поменяй|конвертация)$/,
    how: "exchange",
    unknown: "purchase",
  },
  { pattern: /^(?:продал|сдал)[аи]?$/, how: "sell", unknown: "purchase" },
  { pattern: /^(?:купил[аи]?|взял[аи]?|беру|берем)$/, how: "buy", unknown: "purchase" },
];
type How =
  | "move"
  | "save"
  | "deposit"
  /** Into the hand, from an account that may go unsaid. */
  | "withdraw"
  /** The same, when the text says where from: `достал из копилки`, while `вытащил зуб` paid for it. */
  | "fetch"
  /** `вывел с вклада` and `вывел на карту` tell one side and leave the other open. */
  | "transferOut"
  | "exchange"
  | "sell"
  | "buy"
  | "none";

/** Verbs after which the money is in the hand, or on its way out of the account that was named. */
const TAKES_OUT: ReadonlySet<How> = new Set<How>(["withdraw", "fetch", "transferOut"]);
const TRADES: ReadonlySet<How> = new Set<How>(["exchange", "sell", "buy"]);

function soundsLikeAccount(said: readonly Token[]): boolean {
  return said.some((token) => isAccountWord(token.key) || isBankName(token.key) || isCashWord(token.key));
}

export function readTransfer(line: Line, setting: Setting): Reading | null {
  const usual = line.around.currency ?? setting.bareCurrency;
  const { said, rest } = peelDay(line.tokens, setting.today, hasCoins(usual));
  const dated = { said, rest: withArrow(withoutScene(rest), setting) };
  if (line.tag !== null || findPhrase(dated.rest, ["от"]) !== -1 || isIncoming(dated.rest)) return null;
  // `мне дали 11700 за 100 евро` is an exchange, and `мне перевели 5000` came in.
  const readers = hasWord(dated.rest, TO_ME) ? [tradeTold] : [debtPayment, depositTerm, tradeTold, moveIn];
  const move = readers.reduce<Outcome>((found, read) => found ?? read(dated.rest, setting), null);
  if (move === null) return null;
  if (typeof move === "object" && "entry" in move)
    return readEntry({ ...line, tokens: move.entry(line.tokens) }, setting);
  const when = entryDay(dated.said, line, setting);
  if ("problem" in when) return unclear(when.problem);
  return typeof move === "string"
    ? unclear(move)
    : { ...move, occurredAt: instantOf(setting, when.day), ...(when.dated ? { dated: true } : {}) };
}

/** No move after all, but a payment or an income that reads better in other words. */
type InOtherWords = { readonly entry: (tokens: readonly Token[]) => readonly Token[] };
type Outcome = Move | InOtherWords | UnclearPhrase["reason"] | null;

/** `скинули на карту 3000` is `мне скинули на карту 3000`. */
const RECEIVED: InOtherWords = {
  entry: (tokens) => [{ text: "мне", key: "мне", kind: "word", index: -1, spaced: true }, ...tokens],
};

/** `перевёл за аренду на карту 45000` pays for `аренда`, and whose card it was does not matter. */
function paidWithout(card: Side): InOtherWords {
  const start = (card.said[0]?.index ?? 0) - 1;
  const left = (token: Token) => !card.said.includes(token) && !(token.index === start && TO.test(token.key));
  return { entry: (tokens) => tokens.filter(left) };
}

function moveIn(tokens: readonly Token[], setting: Setting): Outcome {
  const arrow = tokens.findIndex((token) => token.key === "→");
  const place = tokens.findIndex((token) => VERBS.some((verb) => verb.pattern.test(token.key)));
  const said = tokens[place]?.key ?? "";
  const verb = VERBS.find((entry) => entry.pattern.test(said));
  const words = place === -1 ? tokens : without(tokens, place, place + 1);
  const sums = words.filter((token) => !isTradeVerb(token));
  const between = verb === undefined ? betweenSums(sums, setting) : null;
  // `100 евро 11700 динар` may be an exchange as well as one price said twice, and `100 евро за 11700` may be a sale.
  if (between === "" || between === "за") return "bad_exchange";
  const isExchange = FOR.test(between ?? "") || isExchangeOffice(words, setting);
  const isTaken = verb?.how === "buy" && isTakenFromSavings(words, setting);
  const how = isTaken ? "transferOut" : (verb?.how ?? tradeNamed(words, setting) ?? (isExchange ? "exchange" : "none"));
  const route = arrow === -1 ? routeOf(words, how, setting) : arrowRoute(words, setting);
  const saysMore = how === "exchange" && isMoneyAndMore(words, setting);
  if (route === null && saysMore) return "bad_exchange";
  // `мама скинула 5000 на карту` is her money coming in.
  if (route === null || route.amounts[0]?.sign === "+" || route.spare.some(isPersonDoing)) return null;
  if (how === "none" && arrow === -1 && isListOfAccounts(words, route)) return null;
  if (/^(?:перевели|(?:за|до|с)?кинули)$/.test(said) && isSentToMe(route, setting)) return RECEIVED;
  const trades = TRADES.has(how);
  const converts =
    trades ||
    arrow !== -1 ||
    (how === "none" ? isConversion(route) : how === "move" && (isSwap(route) || isIntoMoney(route)));
  return (
    (converts ? exchange(route, how, setting) : null) ??
    (trades ? null : ownMove(route, how, verb?.unknown ?? "purchase", arrow !== -1, setting)) ??
    // Nothing was bought, so `обменял евро на динары 11700` is not spent either. `обменял деньги` lacks every sum.
    (saysMore || (how === "exchange" && route.spare.every((token) => isIdle(token, how))) ? lacking(route) : null)
  );
}

/** `взял из накоплений 5000`, while `взял из накоплений на ремонт 5000` spent them. */
function isTakenFromSavings(tokens: readonly Token[], setting: Setting): boolean {
  const from = peelSide(tokens, FROM, setting);
  const to = peelSide(from.rest, TO, setting).side;
  if (from.side === null || !isSavings(from.side, setting)) return false;
  return to === null || to.hit !== null || soundsLikeAccount(to.said);
}

/** `перевод карта-наличные 5000`: the hyphen between two accounts is an arrow. `евро-карта` is one of them. */
function withArrow(tokens: readonly Token[], setting: Setting): readonly Token[] {
  const isAccount = (token: Token) =>
    currencyWord(token) === null && (accountAt([token], 0, setting) ?? anyCard([token], 0, setting)) !== null;
  const pair = tokens.find((token) => {
    const [from, to, more] = token.key.includes("-") ? tokenize(token.key.replaceAll("-", " ")) : [];
    if (from === undefined || to === undefined || more !== undefined) return false;
    return isAccount(from) && isAccount(to) && !isAccount(token);
  });
  if (pair === undefined) return tokens;
  return tokenize(joinTokens(tokens).replace(pair.text, pair.text.replace("-", " → ")));
}

function lacking({ amounts }: Route): "no_amount" | "bad_exchange" {
  return amounts.length === 0 ? "no_amount" : "bad_exchange";
}

/** `обменял 100 евро на 11700 такси 700` tells of an exchange and more, while `поменял экран 120 евро` was a purchase. */
function isMoneyAndMore(tokens: readonly Token[], setting: Setting): boolean {
  const [first, second] = scanAmounts(tokens, setting.held);
  return first?.start === 0 && first.currency !== null && second !== undefined;
}

const PAYS_OFF =
  /^(?:погас(?:ил[аи]?|ить|и)|погашение|(?:о|за)платил[аи]?|оплатить|оплата|закрыл[аи]?|платеж|внес|внесла)$/;
const OWED = /^(?:долга?|задолженност[ьи]|платеж|взнос|минималк[ау]|полностью)$/;

/**
 * `погасил кредитку 5000`, `платёж по кредитке 5000 с альфы`: the debt of an own card gets smaller, and nothing is
 * bought. `оплатил кредиткой 5000` and `оплатил кредитка 5000` paid with it.
 */
function debtPayment(tokens: readonly Token[], setting: Setting): Outcome {
  const verb = tokens.find((token) => PAYS_OFF.test(token.key))?.key ?? "";
  if (verb === "") return null;
  const owed = /^п(?:огас|латеж)/.test(verb) || tokens.some((token) => OWED.test(token.key));
  const place = tokens.findIndex((token, index) => {
    const hit = token.kind === "word" ? accountAt(tokens, index, setting) : null;
    if (hit === null || !isCredit(hit, setting) || isByMeans(tokens[hit.end - 1] ?? token, setting)) return false;
    const before = tokens[index - 1]?.key ?? "";
    if (PREPOSITIONS.has(before)) return before === "за" || (before === "по" && owed);
    return /^погас/.test(verb) || !/[ая]$/.test(token.key);
  });
  const hit = place === -1 ? null : accountAt(tokens, place, setting);
  if (hit === null) return null;
  const start = PREPOSITIONS.has(tokens[place - 1]?.key ?? "") ? place - 1 : place;
  const words = without(tokens, start, hit.end).filter((token) => !PAYS_OFF.test(token.key) && !OWED.test(token.key));
  const destination = { hit, said: tokens.slice(place, hit.end) };
  return ofOneAccount({ destination, source: null }, words, setting);
}

function isCredit(hit: AccountHit, setting: Setting): boolean {
  return hit.accounts.every((item) =>
    setting.accounts.some((own) => own.item === item && own.words.some(isCreditWord)),
  );
}

/** `открыл вклад 50000`, `закрыл вклад 50000`: the money went to the deposit and came back from it. */
function depositTerm(tokens: readonly Token[], setting: Setting): Outcome {
  const verb = tokens.findIndex((token) => /^(?:открыл[аи]?|открыть|закрыл[аи]?|закрыть)$/.test(token.key));
  const place = verb === -1 ? -1 : tokens.findIndex((token) => SAVINGS.test(token.key));
  if (place === -1 || PREPOSITIONS.has(tokens[place - 1]?.key ?? "")) return null;
  const hit = accountAt(tokens, place, setting);
  const end = hit?.end ?? (/^сч[её]т/.test(tokens[place + 1]?.key ?? "") ? place + 2 : place + 1);
  const side = { hit, said: tokens.slice(place, end) };
  const words = without(tokens, place, end).filter((token) => token !== tokens[verb]);
  const opened = tokens[verb]?.key.startsWith("откр") === true;
  return ofOneAccount(
    opened ? { destination: side, source: null } : { source: side, destination: null },
    words,
    setting,
  );
}

/** A move of which one side is settled and the other may be named among the words left. */
function ofOneAccount(
  sides: Pick<Route, "source" | "destination">,
  words: readonly Token[],
  setting: Setting,
): Outcome {
  const other = peelSide(words, sides.source === null ? FROM : TO, setting);
  const bare = other.side?.hit == null ? peelBare(words, "move", setting) : null;
  const side = bare?.side ?? (other.side !== null && soundsLikeAccount(other.side.said) ? other.side : null);
  const tokens = bare?.rest ?? (side === null ? words : other.rest);
  const route = withAmounts(
    { source: sides.source ?? side, destination: sides.destination ?? side ?? UNSAID, tokens },
    setting,
  );
  if (route === null || route.destination === null) return null;
  if (standalone(route).some((token) => !isIdle(token, "move")) || isPaidFor(route)) return null;
  const [amount, arrived] = route.amounts;
  if (amount === undefined) return "no_amount";
  return wholeMove({ ...route, destination: route.destination }, amount, arrived, setting);
}

/** One move, unless it has two sums of the same money and does not say that the second one arrived. */
function wholeMove(
  route: Route & { readonly destination: Side },
  amount: Candidate,
  given: Candidate | undefined,
  setting: Setting,
): Move | "bad_amount" {
  const second = given === undefined ? null : otherSum(route, amount, given, setting);
  const move = transferOf({ ...route, amount, arrived: second }, setting);
  if (given === undefined || second === null || typeof move === "string") return move;
  if (saysArrived(given, amount, route.tokens)) return move;
  if (move.arrival?.amountMinor === move.amountMinor) return move;
  const sent = currenciesOf(move.currency, route.source, move.sourceId, setting);
  const came = currenciesOf(move.arrival?.currency, route.destination, move.destinationId, setting);
  return came.every((currency) => sent.includes(currency)) ? "bad_amount" : move;
}

/** The currency of one side of a move, or several when an account that could be meant holds another one. */
function currenciesOf(
  written: string | null | undefined,
  side: Side | null,
  id: string | undefined,
  setting: Setting,
): readonly (string | undefined)[] {
  if (written != null) return [written];
  const named = side?.hit?.accounts ?? [];
  const settled = named.filter((account) => account.id === id);
  const accounts = settled.length > 0 ? settled : named;
  return accounts.length > 0 ? accounts.map((account) => account.currency) : [setting.bareCurrency];
}

/**
 * `перевёл 5000 на вклад, дошло 4950`, `карта 5000 = вклад 4950`. In `получил 120000 перевёл 20000` the word is about
 * the first sum.
 */
function saysArrived(given: Candidate, first: Candidate, tokens: readonly Token[]): boolean {
  const before = tokens.slice(Math.max(given.start - 2, first.end), given.start);
  return before.some((token) => /^(?:=|→|(?:пришл|дошл)[оаи]|получил(?:[аи]|ось)?|вышло|итого)$/.test(token.key));
}

/** `карта 45000 наличные 12000`: no word moves anything, so this is what each of them holds. */
function isListOfAccounts(tokens: readonly Token[], { source, destination, amounts }: Route): boolean {
  return (
    source !== null &&
    destination !== null &&
    amounts.length > 1 &&
    !tokens.some((token) => FROM.test(token.key) || TO.test(token.key))
  );
}

/**
 * `перевели 3000 на карту`, `зп скинули на карту 150к`: somebody else sent it, and the account is where it came.
 * Nobody else puts money on a deposit or into cash, so there it is `мы перевели`.
 */
function isSentToMe(route: Route, setting: Setting): boolean {
  const { source, destination, spare, tokens } = route;
  if (destination === null || isCashHit(destination.hit, setting) || isSavings(destination, setting)) return false;
  if (destination.hit === null && !soundsLikeAccount(destination.said)) return false;
  if (source !== null && (source.hit !== null || soundsLikeAccount(source.said))) return false;
  if (tokens.some((token) => token.key === "мы") || isPaidFor(route) || spare.some(isPayee)) return false;
  return ownSide(destination, route, "account") !== null;
}

type Move = Omit<TransferPhrase, "occurredAt" | "dated">;

/** `перевёл 5000 с карты на наличные`, `снял 5000`, `положил 5000 на карту`, and the same without a verb. */
function ownMove(said: Route, how: How, unknown: "account" | "purchase", arrow: boolean, setting: Setting): Outcome {
  const route = arrow ? said : withUnknownNames(said, how);
  const spare = route.spare.filter((token) => !isIdle(token, how));
  let { source, destination } = route;
  if (spare.some(isPersonTo)) return null;
  if (destination === null && how === "save" && spare.length === 0) destination = savingsSide(setting);
  // `перевёл себе 5000`: the money is still there, so it was not spent, but nothing says where it went.
  const kept = how === "move" && route.spare.some(isOwn);
  if (destination === null && kept && spare.length === 0) return "not_understood";
  if (TAKES_OUT.has(how) && destination !== null && isPurpose(destination, route)) destination = null;
  if (
    destination?.hit === null &&
    !arrow &&
    how !== "save" &&
    !isAccountName(destination.said, how, unknown, setting)
  ) {
    return null;
  }
  if (TAKES_OUT.has(how)) {
    // `вытащил зуб 5000`, `вывел пятно с куртки 500`, while `вывел из накоплений 5000` names an account nobody added.
    const given =
      source !== null && (source.hit !== null || soundsLikeAccount(source.said) || isSavings(source, setting));
    if (!given && (how === "fetch" || (how === "transferOut" && source !== null))) return null;
    // `снял квартиру 50000`, `сняли 100 за обслуживание`: something was paid for.
    if (destination === null && spare.length > 0 && spare[0]?.key !== "для") return null;
    destination ??= how === "transferOut" ? UNSAID : cashSide(setting);
    if (how === "transferOut" && source === null && !isCashHit(destination.hit, setting)) source = UNSAID;
  }
  if (destination === null) return null;
  // `внёс наличные 5000` says what was paid in, not where.
  if (how === "deposit" && isCashHit(destination.hit, setting)) return "not_understood";
  if (how === "none" && !arrow && !isPlainRoute(route, spare)) return null;
  if (how !== "none" && !arrow) {
    const own = ownSide(destination, route, unknown);
    if (own === null) return null;
    if (isPayment(route, own, unknown, setting)) return paidWithout(own);
    destination = own;
  }
  const [amount, arrived] = route.amounts;
  if (amount === undefined) return how === "none" && !arrow ? null : "no_amount";
  if (how === "deposit") source ??= cashSource(destination, setting);
  if (source === null || source === UNSAID) source = foreignSource(destination, amount, setting) ?? source;
  if (arrow && arrived !== undefined) {
    const second = otherSum({ ...route, source, destination }, amount, arrived, setting);
    return transferOf({ source, destination, amount, arrived: second, tokens: route.tokens }, setting);
  }
  return wholeMove({ ...route, source, destination }, amount, arrived, setting);
}

/**
 * `перевёл 100 фунтов на карту`: the pounds left the account that holds them, so the card is another one, unless they
 * are on a card by its name.
 */
function foreignSource(destination: Side, amount: Candidate, setting: Setting): Side | null {
  if (amount.currency === null || amount.currency === setting.bareCurrency) return null;
  const holders = holdersOf(amount, setting);
  const isCard = holders.hit?.accounts.some((account) => destination.hit?.accounts.includes(account)) ?? true;
  return isCard || !isAnyAccount(joinTokens(destination.said)) ? null : holders;
}

/**
 * Names of accounts nobody has added yet: `снял 5000 сбер`, `интеза на райф 5000`, and `с карты жены`, `с карты
 * тинькофф` when there is only `Карта`. The bot asks about them.
 */
function withUnknownNames(route: Route, how: How): Route {
  const isName = (token: Token) => isBankName(token.key) || (SAVINGS.test(token.key) && !OWN_MONEY.test(token.key));
  const after = nextTo(route.destination, route);
  // `перевод карта тинькофф 5000` goes from one to the other, and `на карту тинькофф` is one.
  if (route.source === null && after !== undefined && isBankName(after.key) && isBareCard(route.destination)) {
    return {
      ...route,
      source: route.destination,
      destination: nameSide(after, route),
      spare: otherThan(route.spare, [after]),
    };
  }
  const names = standalone(route).filter((token) => isName(token) && token !== after);
  const takes = route.destination !== null || TAKES_OUT.has(how);
  const [first, last] = how === "none" && !takes ? [] : [names[0], names.at(-1)];
  const source = route.source === null ? null : withItsName(route.source, route);
  const sides = {
    source: source ?? (takes || first !== last ? nameSide(first, route) : null),
    destination: takes ? route.destination : nameSide(last, route),
  };
  const taken = [...(sides.source?.said ?? []), ...(sides.destination?.said ?? [])];
  return { ...route, ...sides, spare: otherThan(route.spare, taken) };
}

/** `сбер`, `карта сбер`. */
function nameSide(name: Token | undefined, { spare }: Route): Side | null {
  if (name === undefined) return null;
  const isPart = (token: Token) => isAnyAccount(token.key) && Math.abs(token.index - name.index) === 1;
  return { hit: null, said: spare.filter((token) => token === name || isPart(token)) };
}

function otherThan(tokens: readonly Token[], taken: readonly Token[]): readonly Token[] {
  return tokens.filter((token) => !taken.includes(token));
}

function nextTo(side: Side | null, { tokens }: Route): Token | undefined {
  const last = side?.said.at(-1);
  return last === undefined ? undefined : tokens.find((token) => token.index === last.index + 1);
}

function isBareCard(side: Side | null): boolean {
  return side?.hit != null && /^карт(?:а|очка)$/.test(joinTokens(side.said).toLowerCase());
}

function withItsName(side: Side, route: Route): Side {
  const after = nextTo(side, route);
  if (after === undefined || !isAnyAccount(joinTokens(side.said))) return side;
  return isBankName(after.key) || isPersonFrom(after) ? { hit: null, said: [...side.said, after] } : side;
}

/** A side the text leaves open, so that the bot asks: `вывел на карту 5000` did not come from the usual account. */
const UNSAID: Side = { hit: null, said: [] };

/** Somebody's, or a card that is no account at all: `на мамину карту`, `транспортную карту`. */
const NOT_MINE =
  /^(?:чуж(?:ую|ой)|его|ее|их|(?:транспорт|подароч|проезд|топлив|социаль|скидоч|дискон|бонус|школь)[а-я]*)$/;
/** `на мамину карту`, while in `на машину` nothing follows that it could describe. */
const OF_SOMEBODY = /^[а-я]{2,}ин(?:у|ой|ы)$/;

/**
 * The account, unless the words next to it say that it is not the person's own: `на карту жены`, `карту тройка`.
 * A name no account has stays for the question: `на карту тинькофф`.
 */
function ownSide(side: Side, { tokens }: Route, unknown: "account" | "purchase"): Side | null {
  const [first, last] = [side.said[0], side.said.at(-1)];
  if (first === undefined || last === undefined) return side;
  const before = tokens.find((token) => token.index === first.index - 1);
  const after = tokens.find((token) => token.index === last.index + 1);
  const said = side.hit === null ? side.said : [];
  if ([before, ...said].some((token) => NOT_MINE.test(token?.key ?? ""))) return null;
  if ([before, ...said.slice(0, -1)].some((token) => OF_SOMEBODY.test(token?.key ?? ""))) return null;
  if ([...said, after].some((token) => token !== undefined && isSomebody(token))) return null;
  const named = after?.kind === "word" && !isIdle(after, "move") && !PREPOSITIONS.has(after.key);
  if (!named || side.hit === null || !isAnyAccount(joinTokens(side.said))) return side;
  if (isKnownThing(after.key) || (unknown === "purchase" && !isBankName(after.key))) return null;
  return { hit: null, said: [...side.said, after] };
}

/** `на карту жены`, `на карту Пети`, `на карту продавцу`. */
function isSomebody(token: Token): boolean {
  return !isBankName(token.key) && (isPersonFrom(token) || isPayee(token));
}

/** `личной`, `срочно`: words that say how, not what. */
function isAside(token: Token): boolean {
  const how = /^(?:обратно|срочно|быстро|удачно|выгодно|случайно|временно|заранее|недавно|назад|снова|опять|сразу)$/;
  return looksLikeAdjective(token.key) || how.test(token.key) || CONJUNCTIONS.has(token.key);
}

/** `на карту продавцу`, `мастеру`: people named by what they do. */
function isPayee(token: Token): boolean {
  return isPersonTo(token) || /(?:[влнр]ц|щик|чик|ник|тел|лог|ист|[ео]р)[ую]$/.test(token.key);
}

/** `за аренду`, but not `за октябрь`. */
function isPaidFor({ tokens }: Route): boolean {
  return tokens.some((token, index) => {
    const next = tokens[index + 1];
    return token.key === "за" && next?.kind === "word" && monthOf(next.key) === null && currencyWord(next) === null;
  });
}

/** `перевёл за аренду на карту 45000`, `перевёл на карту 5000 продавцу`: the card is where the seller got it. */
function isPayment(route: Route, own: Side, unknown: "account" | "purchase", setting: Setting): boolean {
  const { source } = route;
  if (isSavings(own, setting) || (source?.hit != null && !isAnyAccount(joinTokens(own.said)))) return false;
  const said = standalone(route);
  if (isPaidFor(route) || said.some(isPayee)) return true;
  // `курс 117` is a rate next to a transfer, and lessons anywhere else.
  const isThing = (token: Token) => isKnownThing(token.key) && !isIdle(token, "move");
  return unknown === "account" && said.some((token) => isThing(token) || DEBTS.has(token.key));
}

/**
 * Spare words that stand on their own: `экран` in `поменял экран 100 евро`, but not what a preposition ties to the
 * rest: `в обменнике`, `у метро`, `для поездки`, `на оплату интернета`.
 */
function standalone({ tokens, amounts }: Route): readonly Token[] {
  let tied: "to" | "of" | null = null;
  return tokens.filter((token, index) => {
    const counted = amounts.some((item) => index >= item.start && index < item.end);
    if (token.kind !== "word" || counted) {
      tied = null;
      return false;
    }
    if (PREPOSITIONS.has(token.key)) {
      tied = token.key === "за" ? null : "to";
      return false;
    }
    const belongs = tied === "to" || (tied === "of" && /[аяыи]$/.test(token.key));
    if (belongs && !looksLikeAdjective(token.key)) tied = "of";
    else if (!belongs) tied = null;
    return !belongs;
  });
}

/**
 * `снял 5000 на продукты`: cash was taken out for something, and what it buys is written down when it is bought.
 * In `сняли на выходные домик 5000` the words come first, because they name what was paid for.
 */
function isPurpose(destination: Side, route: Route): boolean {
  const [first] = destination.said;
  const [amount] = route.amounts;
  if (destination.hit !== null || first === undefined) return false;
  if (soundsLikeAccount(destination.said)) return false;
  if (destination.said.every((token) => isIdle(token, "withdraw"))) return true;
  const amountIndex = amount === undefined ? undefined : route.tokens[amount.start]?.index;
  return route.source?.hit != null || (amountIndex !== undefined && amountIndex < first.index);
}

/**
 * Without a verb the destination must be known and nothing else said. Between two known accounts an adjective may
 * stay: in `с карты личной на наличные` it describes the card, even if the card is just called `Карта`. So may a
 * verb that buys nothing: `вернул на карту 5000 с вклада`. An unknown `с кредитки` is still an account, and money
 * that moved must not be recorded as spent.
 */
function isPlainRoute({ source, destination }: Route, spare: readonly Token[]): boolean {
  if (destination === null) return false;
  if (source === null) return spare.length === 0;
  const others = spare.filter((token) => !isMovingVerb(token.key));
  if (source.hit === null || destination.hit === null) return others.length === 0 && soundsLikeAccount(source.said);
  return others.every((token) => looksLikeAdjective(token.key));
}

function isMovingVerb(key: string): boolean {
  return /[а-я]{2}[аеиоуыя]л[аи]?$/.test(key) && !isSpendingVerb(key) && !isKnownThing(key);
}

/** What money is called when it is moved: `перевёл остаток на вклад`, `закинул зп на карту`. */
const OWN_MONEY = /^(?:остат(?:ок|ки)|излишк[аи]?|сбережения|накопления|средства?|выручк[ау])$/;

function isIdle(token: Token, how: How): boolean {
  if (token.kind !== "word" || FILLERS.has(token.key) || MONEY.has(token.key) || isOwn(token)) return true;
  // `снял с евро 100 по курсу 117`.
  if (/^(?:по|курсу)$/.test(token.key)) return true;
  if (how === "none") return false;
  if (OWN_MONEY.test(token.key)) return true;
  if (TAKES_OUT.has(how)) {
    // `в банкомате`, `2 раза по 5000`.
    const says = /^(?:банкомат|банк|отделени|касс|налич|налик|нал$|кэш|кеш|atm$|(?:раза?|два|три)$)/;
    return says.test(token.key) || isBankName(token.key);
  }
  if (TRADES.has(how) && /^(?:обмен|менячниц|банк|касс|покупка$|продажа$)/.test(token.key)) return true;
  if (!TRADES.has(how) && (INCOME_NOUNS.has(token.key) || isAside(token))) return true;
  // `обменял 200 евро по курсу 117`, `перевёл 500 евро на карту, пришло 58600`.
  return /^(?:по|курсу?|итого|получил[аи]?|получилось|вышло|пришл[оаи]|дошл[оаи]|дали|валют[аыу])$/.test(token.key);
}

/** `себе`, `между своими счетами`. */
function isOwn(token: Token): boolean {
  return /^(?:себе|свои(?:ми)?|моими|между|счетами|картами)$/.test(token.key);
}

const SAVINGS = /^(?:вклад|депозит|копилк|накопит|накоплен|сберегат|сбережен|заначк|подушк|резерв)/;
/** Money for these is given away: none of them is an account of one's own. */
const GIVEN_AWAY = /^(?:фонд|приют|храм|церк|монастыр|мечет|благотворительн|пожертвован|сбор|донат)/;

function isSavings(side: Side, setting: Setting): boolean {
  const accounts = side.hit?.accounts ?? [];
  if (side.hit === null) return side.said.some((token) => SAVINGS.test(token.key));
  return accounts.every((item) => setting.accounts.some((own) => own.item === item && own.words.some(isSavingsWord)));
}

function isSavingsWord(word: string): boolean {
  return SAVINGS.test(word);
}

function isAccountName(said: readonly Token[], how: How, unknown: "account" | "purchase", setting: Setting): boolean {
  const named = said.filter((token) => !MINE.test(token.key));
  const [first] = named;
  // `на вклад 20000` without a verb is not spent either, while `на счёт 500` says too little.
  const key = first?.key ?? "";
  if (how === "none") return named.length === 1 && (SAVINGS.test(key) || isBankName(key) || isCashWord(key));
  if (soundsLikeAccount(said) || SAVINGS.test(key)) return true;
  if (unknown === "purchase" || first === undefined || said.some((token) => GIVEN_AWAY.test(token.key))) return false;
  // `перевёл 5000 на ремонт` pays for something; `перевёл 5000 на сбер` needs an account nobody added yet.
  return (
    !setting.knowsAccounts || (categoryOf(said, setting) === null && !said.some((token) => isKnownThing(token.key)))
  );
}

/** `отложил 10000` goes to the only account for savings. The bot asks when there are several, or none. */
function savingsSide(setting: Setting): Side {
  const accounts = setting.accounts.filter((own) => own.words.some(isSavingsWord));
  return accounts.length === 1 ? { hit: hitOf(accounts.map(({ item }) => item)), said: [] } : UNSAID;
}

function cashSide(setting: Setting): Side {
  const accounts = setting.accounts.filter(isCash).map((account) => account.item);
  const [name] = tokensOfCash;
  return { hit: hitOf(accounts), said: name === undefined ? [] : [name] };
}
const tokensOfCash: readonly Token[] = [{ text: CASH_NAME, key: CASH_NAME, kind: "word", index: 0, spaced: true }];

/** `положил на карту` is cash that went into the account, when there is one cash account to take it from. */
function cashSource(destination: Side, setting: Setting): Side | null {
  const cash = cashSide(setting);
  const target = settleAccount(destination.hit);
  const own = settleAccount(cash.hit, { exceptId: target?.id, usual: target?.currency });
  if (own === null || (target !== null && own.currency !== target.currency)) return null;
  return { hit: hitOf([own]), said: cash.said };
}

/** `100 евро в динары 11700`: two amounts in different currencies are an exchange without a word for it. */
function isConversion({ amounts, destination }: Route): boolean {
  const [first, second] = amounts;
  return (
    destination !== null && second !== undefined && first?.currency !== null && second.currency !== first?.currency
  );
}

/** `перевёл 100 евро, получил 11700`: it went nowhere by name, but came back as other money. */
function isSwap({ amounts, destination, tokens }: Route): boolean {
  const [first, second] = amounts;
  if (destination !== null || first === undefined || second === undefined) return false;
  // `перевёл 100 евро, дошло 97` is about a fee.
  const isOther = second.currency === null ? compare(second.value, first.value) > 0 : true;
  return isOther && first.currency !== second.currency && saysArrived(second, first, tokens);
}

/** `перевёл 100 евро в динары`: the word is no name of an account, and several may hold such money. */
function isIntoMoney({ amounts: [amount], destination }: Route): boolean {
  const named = destination?.said.length === 1 ? currencyWord(destination.said[0]) : null;
  if (named === null || !("code" in named) || destination?.hit?.accounts.length === 1) return false;
  return amount !== undefined && amount.currency !== null && amount.currency !== named.code;
}

/** `обменник 100 евро 11700`, while `обменник 500` says too little. */
function isExchangeOffice(tokens: readonly Token[], setting: Setting): boolean {
  if (!/^(?:обменник|обменка|менячница)$/.test(tokens[0]?.key ?? "")) return false;
  const [first, second, more] = scanAmounts(tokens, setting.held);
  return second !== undefined && more === undefined && first?.currency !== second.currency;
}

/** `100 евро на 11700 динар`, `100 евро = 11700`, `100 евро по курсу 117`: one sum of money for another. */
const FOR = /^(?:, )?(?:на|в|=|по|(?:по )?курсу?)$/;

/** What stands between two sums in different currencies, when not a word is said besides. */
function betweenSums(tokens: readonly Token[], setting: Setting): string | null {
  const [first, second, third] = scanAmounts(tokens, setting.held);
  if (first === undefined || second === undefined || third !== undefined) return null;
  if (first.start !== 0 || second.end !== tokens.length) return null;
  if (!isOtherMoney(first, second, setting)) return null;
  return tokens
    .slice(first.end, second.start)
    .map((token) => token.key)
    .join(" ");
}

/** Sums in two currencies. `100 евро на 3` is a bill for three. */
function isOtherMoney(first: Candidate, second: Candidate, { bareCurrency }: Setting): boolean {
  const isSum = (item: Candidate) => item.currency !== null || sizeOf(item) >= 50;
  return (first.currency ?? bareCurrency) !== (second.currency ?? bareCurrency) && isSum(first) && isSum(second);
}

/** `покупка 100 евро за 11750`, `продажа 100 евро 11650`, while `покупка 100 евро` is a price. */
function tradeNamed([first, ...rest]: readonly Token[], setting: Setting): "buy" | "sell" | null {
  if (!/^(?:покупка|продажа)$/.test(first?.key ?? "") || scanAmounts(rest, setting.held).length < 2) return null;
  return first?.key === "покупка" ? "buy" : "sell";
}

const GAVE = /^(?:(?:отдал|(?:за|у)платил|сдал|продал)[аи]?|дала?)$/;
const GOT = /^(?:(?:получил|взял|купил)[аи]?|(?:вы)?дали|пришло|вышло|получилось)$/;

export function isTradeVerb({ key }: Token): boolean {
  return GAVE.test(key) || GOT.test(key);
}

/** `отдал …, получил …`: one of two verbs says what was given, the other what was got for it. */
export function tellsTrade(tokens: readonly Token[]): boolean {
  const [one, other, more] = tokens.filter(isTradeVerb);
  return one !== undefined && other !== undefined && more === undefined && GAVE.test(one.key) !== GAVE.test(other.key);
}

/**
 * `купил 100 евро отдал 11800`, `отдал 100 евро, получил 11700`, `дали 11700 за 100 евро`: two sums of different money
 * and which of them was given. `получил 500 евро за 3 урока` was earned.
 */
function tradeTold(tokens: readonly Token[], setting: Setting): Outcome {
  // `купил за 100 евро = 11800 динар` is one price said twice.
  if (!tokens.some(isTradeVerb) || tokens.some(({ key }) => key === "=")) return null;
  const [first, second, more] = scanAmounts(tokens, setting.held);
  if (first === undefined || second === undefined || more !== undefined || !isOtherMoney(first, second, setting)) {
    return null;
  }
  const isGiven = isFirstGiven(tokens, first, second);
  if (isGiven === null) return null;
  const [one = 0, other = 0] = [first, second].map((sum) => {
    return sizeOf(sum) / priceLevel(sum.currency ?? setting.bareCurrency);
  });
  // `отдал 100 евро, получил 120000` tells of a payment and of pay, and `купил 2 сома за 900` of fish.
  if (Math.max(one, other) > Math.min(one, other) * FARTHEST_RATE) return tellsTrade(tokens) ? "several" : null;
  // The verbs keep the sums apart: `100 евро отдал 50` is not 100.50.
  const words = tokens
    .filter((token) => !TO_ME.has(token.key) && !/^(?:(?:об|по|раз)?менял[аи]?|я|мы)$/.test(token.key))
    .map((token) => (isTradeVerb(token) ? { ...token, key: ",", kind: "mark" as const } : token));
  const how = isGiven ? "sell" : "buy";
  const route = routeOf(words, how, setting);
  return route === null ? null : exchange(route, how, setting);
}

/** Prices next to dinars are only known roughly, and nobody changes money at ten times less. */
const FARTHEST_RATE = 10;

/**
 * Each of two verbs goes with the sum on its side. Of a single one the other sum is the price: `отдал 11800 за 100
 * евро`, `за 100 евро дали 11700`. Null when the words do not tell.
 */
function isFirstGiven(tokens: readonly Token[], first: Candidate, second: Candidate): boolean | null {
  const [one, other] = tokens.filter(isTradeVerb);
  if (one === undefined) return null;
  const gave = GAVE.test(one.key);
  if (other !== undefined) return tellsTrade(tokens) ? gave : null;
  const isPrice = (sum: Candidate) => tokens[sum.start - 1]?.key === "за";
  return isPrice(first) === isPrice(second) ? null : gave === isPrice(second);
}

type Exchanged = Move | "bad_amount" | "bad_exchange" | "no_amount" | "no_price" | null;

/**
 * `обменял 500 евро на 58600 динар`, `по 117`, and `купил 100 евро за 11700 динар`. The first amount leaves and the
 * second arrives; a purchase of currency is the other way round.
 */
function exchange(route: Route, how: How, setting: Setting): Exchanged {
  const half = how === "buy" || how === "sell" ? halfTrade(route, how, setting) : null;
  if (half !== null) return half;
  const [first, given] = route.amounts;
  if (first === undefined || (first.currency === null && given?.currency == null)) return null;
  // `купил на 100 евро` does not say what was bought.
  if (how === "buy" && route.tokens[first.start - 1]?.key === "на") return given === undefined ? null : "bad_exchange";
  // `в обменнике`, `у метро` say where it was. `поменял колесо 100 евро` was a purchase.
  if (standalone(route).some((token) => !isIdle(token, how) && !isAside(token))) return null;
  const second = given === undefined ? null : otherSum(route, first, given, setting);
  const trade = how === "sell" || how === "buy";
  const usual = setting.bareCurrency ?? null;
  const currencies = [first.currency ?? usual, second?.currency ?? usual];
  if (trade && second === null) {
    if (!isForeignOnly(route, how, first, setting)) return null;
    // `продал 100 евро` lacks what came for them, as `обменял 100 евро` does.
    if (how === "buy") return "no_price";
  }
  if (
    trade &&
    second !== null &&
    (currencies[0] === currencies[1] || !currencies.every((code) => code !== null && isMoney(code, setting)))
  ) {
    return null;
  }
  if (second === null) {
    const { source, tokens } = route;
    // `обменял 100 евро в аэропорту` names no account.
    const placed = route.destination?.hit === null && !soundsLikeAccount(route.destination.said);
    const word = currencyWord(route.destination?.said[0]);
    const destination = placed && word === null ? null : route.destination;
    if (destination?.said.some((token) => currencyWord(token) === null)) {
      return transferOf({ source, destination, amount: first, arrived: null, tokens }, setting);
    }
    // `обменял 100 евро на динары` and `обменял 100 евро` do not say how many arrived.
    const arrivesIn = destination === null ? usual : word !== null && "code" in word ? word.code : null;
    if (arrivesIn === null || arrivesIn === currencies[0]) return "bad_exchange";
    return arrivingIn(arrivesIn, { source, amount: first, tokens }, setting);
  }
  const [amount, arrived] = how === "buy" ? [second, first] : [first, second];
  const destination = route.destination?.hit ? route.destination : holdersOf(arrived, setting);
  const source = route.source?.hit ? route.source : holdersOf(amount, setting);
  return transferOf({ source, destination, amount, arrived, tokens: route.tokens }, setting);
}

/** `купил сома за 900` is fish, unless there is an account in soms. */
function isMoney(code: string, setting: Setting): boolean {
  return setting.held.has(code) || /^(?:EUR|USD|GBP|CHF|CNY)$/.test(code);
}

/** A move into another currency that does not say how much of it arrived. */
function arrivingIn(
  arrivesIn: string,
  given: { readonly source: Side | null; readonly amount: Candidate; readonly tokens: readonly Token[] },
  setting: Setting,
): Move | "bad_amount" {
  const move = transferOf({ ...given, destination: UNSAID, arrived: null }, setting);
  return typeof move === "string" ? move : { ...move, arrivesIn };
}

/** `купил евро на 11750` says what was paid, and `продал евро за 11750` what came: the euros are missing. */
function halfTrade(route: Route, how: "buy" | "sell", setting: Setting): Exchanged {
  const [paid, other] = route.amounts;
  const named = [...(route.destination?.said ?? []), ...(route.source?.said ?? []), ...standalone(route)];
  const [word, ...rest] = named.filter((token) => !isIdle(token, how) && !isAside(token));
  const currency = currencyWord(word);
  if (rest.length > 0 || currency === null || !("code" in currency)) return null;
  if (other !== undefined && !isRate(other, route.tokens)) return null;
  if (!isMoney(currency.code, setting) || currency.code === (paid?.currency ?? setting.bareCurrency)) return null;
  // `купил евро` lacks both sums, and the first to ask for is how many.
  if (how === "sell" || paid === undefined) return lacking(route);
  // `купил евро на 11700 по 117`.
  const rate = other === undefined ? null : { ...other, currency: currency.code };
  const bought = rate === null ? null : otherSum({ ...route, source: null, destination: null }, paid, rate, setting);
  if (bought !== null) {
    const source = route.source?.hit ? route.source : holdersOf(paid, setting);
    const destination = holdersOf(bought, setting);
    return transferOf({ source, destination, amount: paid, arrived: bought, tokens: route.tokens }, setting);
  }
  return arrivingIn(currency.code, { source: null, amount: paid, tokens: route.tokens }, setting);
}

/** `обменял 100 евро на динары, вышло 11700`: the currency stands where the account would. */
function inNamed(amount: Candidate, destination: Side | null): Candidate {
  const named = destination?.said.length === 1 ? currencyWord(destination.said[0]) : null;
  return amount.currency === null && named !== null && "code" in named ? { ...amount, currency: named.code } : amount;
}

function isRate(given: Candidate, tokens: readonly Token[]): boolean {
  return /^(?:по|курсу?)$/.test(tokens[given.start - 1]?.key ?? "");
}

/**
 * What the second number says about the other side: a sum, or a rate as in `200 евро по 117`. Null when the rate makes
 * no whole sum, so that the bot asks how much has arrived.
 */
function otherSum(
  route: Pick<Route, "source" | "destination" | "tokens">,
  amount: Candidate,
  given: Candidate,
  setting: Setting,
): Candidate | null {
  const other = inNamed(given, route.destination);
  if (!isRate(given, route.tokens)) return other;
  const holds = (sum: Candidate, side: Side | null) =>
    sum.currency ?? side?.hit?.accounts[0]?.currency ?? setting.bareCurrency;
  // `11700 динар на евро по 117`: the rate is the price of the dearer money, which dinars and roubles do not tell.
  const [from, to] = [holds(amount, route.source), holds(other, route.destination)];
  if (hasCoins(from) || (hasCoins(to) && compare(given.value, whole(1)) <= 0) || from !== setting.bareCurrency) {
    return { ...other, value: multiply(amount.value, given.value) };
  }
  if (!hasCoins(to)) return null;
  const { units, scale } = given.value;
  const value = divide({ ...amount.value, units: amount.value.units * 10n ** BigInt(scale) }, units);
  return value === null || toMinor(value, 2) === null ? null : { ...other, value };
}

/** `купил 100 евро в обменнике` and nothing else: money for money, and half of it is missing. */
function isForeignOnly({ spare, source, destination }: Route, how: How, amount: Candidate, setting: Setting): boolean {
  const words = [...spare, ...(source?.said ?? []), ...(destination?.said ?? [])];
  if (amount.currency === null || amount.currency === setting.bareCurrency) return false;
  return isMoney(amount.currency, setting) && words.every((token) => isIdle(token, how));
}

/** The accounts that hold the currency of an amount. No name was said for them. */
function holdersOf(amount: Candidate, setting: Setting): Side {
  const currency = amount.currency ?? setting.bareCurrency;
  const accounts = setting.accounts
    .filter((account) => account.item.currency === currency)
    .map((account) => account.item);
  return { hit: hitOf(accounts), said: [] };
}

function transferOf(
  input: {
    readonly source: Side | null;
    readonly destination: Side;
    readonly amount: Candidate;
    readonly arrived: Candidate | null;
    readonly tokens: readonly Token[];
  },
  setting: Setting,
): Move | "bad_amount" {
  const { amount, arrived, tokens } = input;
  const sourceHit = input.source?.hit ?? null;
  const known = settleAccount(sourceHit, { written: amount.currency });
  const target = settleAccount(input.destination.hit, {
    written: (arrived ?? amount).currency,
    usual: arrived === null ? (known?.currency ?? setting.bareCurrency) : null,
    exceptId: known?.id,
  });
  const source = known ?? settleAccount(sourceHit, { written: amount.currency, exceptId: target?.id });
  const amountMinor = minorOf(amount.value, amount.currency, source?.currency ?? setting.bareCurrency);
  const arrivedMinor =
    arrived === null ? null : minorOf(arrived.value, arrived.currency, target?.currency ?? setting.bareCurrency);
  if (amountMinor === null || amountMinor <= 0 || (arrived !== null && (arrivedMinor ?? 0) <= 0)) return "bad_amount";
  const written = input.destination.said;
  const arrivedText = arrived === null ? "" : joinTokens(tokens.slice(arrived.start, arrived.end));
  return {
    type: "transfer",
    amountMinor,
    currency: amount.currency,
    sourceName: sideName(input.source, source),
    destinationText: destinationText(input.destination, target, written, arrivedText),
    ...(source === null ? {} : { sourceId: source.id }),
    ...(target === null ? {} : { destinationId: target.id }),
    ...(arrived === null || arrivedMinor === null
      ? {}
      : { arrival: { amountMinor: arrivedMinor, currency: arrived.currency } }),
  };
}

function sideName(side: Side | null, settled: KnownAccount | null): string | null {
  if (side === UNSAID) return "";
  if (side === null || side.said.length === 0) return settled?.name ?? null;
  // `снял со счёта` means the usual one.
  if (side.hit === null && /^счета$/.test(joinTokens(side.said))) return null;
  return side.hit === null ? tidy(joinTokens(side.said)) : nameOf(side.hit, settled, side.said);
}

/**
 * A settled account goes by its name. Otherwise the text also keeps the amount that arrived, as `TransferPhrase` says.
 * It is empty when nothing but that amount was written: `обменял 500 евро на 58600 динар`.
 */
function destinationText(side: Side, settled: KnownAccount | null, written: readonly Token[], arrived: string): string {
  if (settled !== null) return settled.name;
  const isAmountOnly = arrived !== "" && written.every((token) => currencyWord(token) !== null);
  if (written.length === 0 || isAmountOnly) return "";
  const text = tidy(side.hit === null ? joinTokens(written) : nameOf(side.hit, null, written));
  return arrived === "" || text.includes(arrived) ? text : `${text} ${arrived}`;
}

const FROM = /^(?:с|со|из)$/;
const TO = /^(?:на|в|во)$/;

/** Finds both sides wherever they stand and leaves the numbers and the spare words. */
function routeOf(tokens: readonly Token[], how: How, setting: Setting): Route | null {
  const from = peelSide(tokens, FROM, setting);
  const place = how === "withdraw" && from.side === null ? peelPlace(tokens, setting) : from;
  const to = peelSide(place.rest, TO, setting);
  const sides = { source: place.side, destination: to.side };
  const first = peelBare(to.rest, how, setting);
  if (first === null || (sides.source !== null && sides.destination !== null && !TAKES_OUT.has(how))) {
    return withAmounts({ ...sides, tokens: to.rest }, setting);
  }
  const second = peelBare(first.rest, how === "none" && isCashWord(first.word.key) ? "move" : how, setting);
  if (TAKES_OUT.has(how)) return takenOut(sides, [first, ...(second === null ? [] : [second])], to.rest, setting);
  // Accounts without a preposition: `наличные на карту 5000`, `внёс 5000 наличных на карту`.
  if (sides.destination !== null) return withAmounts({ ...sides, source: first.side, tokens: first.rest }, setting);
  if (second !== null && sides.source === null) {
    // `перевод карта нал 5000`: of two the first is where the money was, unless `пополнил карту налом` or `карту нал`.
    const isPaid = isPaidWith(second.word, setting) || (second.byMeans && /[ую]$/.test(first.word.key));
    const swapped = isPaid && !first.byMeans && !GIVES_CASH.has(how);
    const [source, destination] = swapped ? [second.side, first.side] : [first.side, second.side];
    return withAmounts({ source, destination, tokens: second.rest }, setting);
  }
  // Without a verb one account is no move, unless it is `с карты нал 5000`, and `пополнил тройку картой` names what it was paid from.
  if (how === "none" && !(sides.source !== null && isCashWord(first.word.key))) {
    return withAmounts({ ...sides, tokens: to.rest }, setting);
  }
  const paidFrom = first.byMeans && !GIVES_CASH.has(how) && sides.source === null;
  const side = paidFrom ? { source: first.side } : { destination: first.side };
  return withAmounts({ ...sides, ...side, tokens: first.rest }, setting);
}
/** `обменял 100 евро на 11700 наличными`: cash is what the person got. */
const GIVES_CASH: ReadonlySet<How> = new Set<How>(["exchange", "sell"]);

/** `снял 5000 карта`, `снял вклад 5000`, `снял 5000 нал`: an account gave the money, and cash is what came of it. */
function takenOut(
  sides: Pick<Route, "source" | "destination">,
  bare: readonly Bare[],
  tokens: readonly Token[],
  setting: Setting,
): Route | null {
  const cash = bare.find(({ side }) => isCashHit(side.hit, setting));
  const other = bare.find((item) => item !== cash);
  const taken = [cash, other].flatMap((item) => item?.side.said ?? []);
  return withAmounts(
    {
      source: sides.source ?? other?.side ?? null,
      // `снял 5000 наличных на продукты`.
      destination: cash !== undefined && sides.destination?.hit == null ? cash.side : sides.destination,
      tokens: tokens.filter((token) => !taken.includes(token)),
    },
    setting,
  );
}

/** `снял 5000 в альфе`, `снял в тинькофф 5000`, `снял на карте 5000`: the place is the account that gave it. */
function peelPlace(tokens: readonly Token[], setting: Setting): Peeled {
  for (const [index, token] of tokens.entries()) {
    const inside = /^во?$/.test(token.key) || (token.key === "на" && isPlaceForm(tokens[index + 1]?.key ?? ""));
    const hit = inside ? accountAt(tokens, index + 1, setting) : null;
    // A machine of a bank that no account is with says nothing about the account.
    if (inside && hit === null && isBankName(tokens[index + 1]?.key ?? "")) {
      return { side: null, rest: without(tokens, index, index + 2) };
    }
    if (hit === null || isCashHit(hit, setting)) continue;
    return { side: { hit, said: tokens.slice(index + 1, hit.end) }, rest: without(tokens, index, hit.end) };
  }
  return { side: null, rest: tokens };
}

/** `карта → наличные 5000`, `100 евро → 11700`: the arrow divides the sides. */
function arrowRoute(tokens: readonly Token[], setting: Setting): Route | null {
  const arrow = tokens.findIndex((token) => token.key === "→");
  const [left, right] = [sideOf(tokens.slice(0, arrow), setting), sideOf(tokens.slice(arrow + 1), setting)];
  return withAmounts({ source: left.side, destination: right.side, tokens: [...left.rest, ...right.rest] }, setting);
}

function sideOf(tokens: readonly Token[], setting: Setting): Peeled {
  const words = tokens.filter((token) => !FROM.test(token.key) && !TO.test(token.key));
  const named = peelBare(words, "move", setting);
  if (named !== null) return named;
  // `100 евро → карта по 117`: the rate is no part of the name.
  const isName = (token: Token, index: number) => !isCounted(words, index) && !/^(?:по|курсу?)$/.test(token.key);
  const said = words.filter((token, index) => token.kind === "word" && isName(token, index));
  return {
    side: said.length === 0 ? null : { hit: null, said },
    rest: words.filter((token) => !said.includes(token)),
  };
}

function withAmounts(
  said: { readonly source: Side | null; readonly destination: Side | null; readonly tokens: readonly Token[] },
  setting: Setting,
): Route | null {
  const usual = setting.bareCurrency;
  // `с евро на карту 100 по 117`, while `с карты на наличные 2 по 5000` are two times five thousand.
  const isSold =
    said.source?.hit?.accounts.every((account) => account.currency !== usual) === true &&
    said.destination?.hit?.accounts.some((account) => account.currency !== usual) !== true;
  const parts = { ...said, tokens: ratesApart(said.tokens, isSold) };
  const scanned = scanAmounts(parts.tokens, setting.held);
  // `Снятие 5000 р. ATM 123`: the number belongs to the machine, while `120к отложил 20к` has two sums.
  const isCode = (item: Candidate) => {
    const before = parts.tokens[item.start - 1];
    const isName = isLatin(before) && before?.key !== THOUSANDS;
    return item.currency === null && isName && currencyWord(before) === null;
  };
  const amounts = scanned.length > 1 ? scanned.filter((item) => !isCode(item)) : scanned;
  if (amounts.length > 2 || amounts.some((item) => item.unknownCurrency)) return null;
  const spare = parts.tokens.filter((_, index) => !amounts.some((item) => index >= item.start && index < item.end));
  return { ...parts, amounts, spare: spare.filter((token) => token.kind === "word" && !TO.test(token.key)) };
}

/**
 * `купил евро на 11700 по 117`: so many are not counted as `2 по 5000` are, so what follows is the rate. `sold` when
 * foreign money goes for the usual one, which always has a rate. `2 раза по 100` is still counted.
 */
function ratesApart(tokens: readonly Token[], sold: boolean): readonly Token[] {
  return tokens.map((token, index) => {
    const [before, last] = [tokens[index - 2], tokens[index - 1]];
    const isLarge =
      /^(?:\d{4,}|\d+[.,]\d{3})$/.test(last?.key ?? "") || (before?.kind === "number" && last?.kind === "number");
    const isSum = isLarge || (sold && /^\d{2,}/.test(last?.key ?? ""));
    return token.key === "по" && isSum ? { ...token, key: "курсу" } : token;
  });
}

type Peeled = { readonly side: Side | null; readonly rest: readonly Token[] };

/** The account after a preposition. An unknown name runs up to the next preposition or number. */
function peelSide(tokens: readonly Token[], preposition: RegExp, setting: Setting): Peeled {
  let unknown: Peeled | null = null;
  for (const [index, token] of tokens.entries()) {
    // `на карте` is where the money lies, not where it goes.
    if (!preposition.test(token.key) || (preposition === TO && isPlaceForm(tokens[index + 1]?.key ?? ""))) continue;
    const hit = accountAt(tokens, index + 1, setting);
    if (hit !== null) {
      const said = tokens.slice(index + 1, hit.end);
      if (preposition === TO && said.some((word) => isPlaceForm(word.key))) continue;
      return { side: { hit, said }, rest: without(tokens, index, hit.end) };
    }
    if (unknown !== null) continue;
    let end = index + 1;
    while (end < tokens.length && !isSum(tokens, end) && !isBreak(tokens[end])) end += 1;
    if (end === index + 1) continue;
    unknown = { side: { hit: null, said: tokens.slice(index + 1, end) }, rest: without(tokens, index, end) };
  }
  return unknown ?? { side: null, rest: tokens };
}

function isBreak(token: Token | undefined): boolean {
  return token === undefined || PREPOSITIONS.has(token.key) || /^(?:,|курсу?)$/.test(token.key);
}

/** A number, in words too: `на одиннадцать тысяч`, while `на одну карту` names an account. */
function isSum(tokens: readonly Token[], index: number): boolean {
  if (tokens[index]?.kind === "number") return true;
  const number = readNumber(tokens, index);
  return number !== null && compare(number.value, whole(10)) >= 0;
}

type Bare = {
  readonly side: Side;
  /** Its first word. */
  readonly word: Token;
  readonly rest: readonly Token[];
  readonly byMeans: boolean;
};

function peelBare(tokens: readonly Token[], how: How, setting: Setting): Bare | null {
  for (const [index, token] of tokens.entries()) {
    if (token.kind !== "word" || PREPOSITIONS.has(tokens[index - 1]?.key ?? "") || isCounted(tokens, index)) continue;
    // `евро 500` is an amount, unless `на динары` stood between the two.
    const counts = tokens[index + 1]?.kind === "number" && followsPrevious(tokens, index + 1);
    if (currencyWord(token) !== null && counts) continue;
    // `пополнил карту 5000`, `снял 5000 карта`: with such a verb it is the person's card, whatever it is called. So it
    // is next to cash: `карта наличные 5000`.
    const isMoved = how !== "none" || isCashWord(tokens[index + 1]?.key ?? "");
    const any = !isMoved || TRADES.has(how) ? null : anyCard(tokens, index, setting);
    const hit = accountAt(tokens, index, setting, !TAKES_OUT.has(how)) ?? any;
    if (hit === null) continue;
    const said = tokens.slice(index, hit.end);
    const rest = without(tokens, index, hit.end);
    return { side: { hit, said }, word: token, rest, byMeans: isByMeans(token, setting) };
  }
  return null;
}
