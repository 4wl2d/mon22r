import type { UnclearPhrase } from "../intents.js";
import { POINTS, scanAmounts } from "./amounts.js";
import { currencySaid } from "./currencies.js";
import { peelDay } from "./dates.js";
import { directionAbove, type Surroundings } from "./entries.js";
import { isPersonDoing, isPersonFrom } from "./forms.js";
import { accountSaid, dayPart, isIdle, isPriced, isShop, saysTotal, shapeIn, shareIn, TOTALS } from "./headings.js";
import { kindOf } from "./kinds.js";
import { once } from "./once.js";
import type { Setting } from "./setting.js";
import { joinTokens, type Token, tokenize } from "./tokens.js";
import { readTransfer } from "./transfers.js";
import { MONEY, PREPOSITIONS, wordSet } from "./words.js";

/**
 * The total of a list is not one more purchase. Arithmetic decides: an amount equal to what stands before it, or
 * after it when it comes first, repeats those entries. A total that differs is not written either, and the person is
 * told, because something may be missing.
 */

/** One entry of a message, with what the text around it adds. */
export type Piece = {
  readonly source: string;
  readonly around: Surroundings;
  /** `кофе 350, сколько осталось на кафе`: a question or a command that stood next to an entry. */
  readonly asks?: true;
};

type Sum = {
  /** `said`: `итого 720`, `= 720`, `лидл 720:`. `bare`: nothing but an amount. */
  readonly kind: "said" | "bare" | "item";
  readonly size: number;
  readonly currency: string | null;
  readonly isIncome: boolean;
  /** Says what was bought or who paid, and not only that it is a total. */
  readonly isNamed: boolean;
  /** `обед всего 500`: an entry that may add up the others. */
  readonly saysTotal: boolean;
  /** The day and the account said beside the amount. */
  readonly said: Surroundings;
};

/** `сумма чека`, `итого по чеку`, `общая стоимость`, `с вас`: they name nothing beside a total. */
const RECEIPT = /^(?:чек[ауе]?|касс[аеуы]|стоимость|заказа|вас|меня)$/;
/** `со скидкой 150`, `с учётом скидки 150`: what was paid for everything in the end. */
const AT_DISCOUNT = /(?:^| )(?:со скидкой|(?:с учетом|за вычетом|после) скидки)(?: |$)/;

function isAtDiscount(tokens: readonly Token[]): boolean {
  return AT_DISCOUNT.test(tokens.map(({ key }) => key).join(" "));
}

/** Null for a piece without a price. */
function sumOf(source: string, setting: Setting, around: Surroundings = {}): Sum | null {
  return isPriced(source, setting) ? amountIn(source, setting, around) : null;
}

function amountIn(source: string, setting: Setting, around: Surroundings = {}): Sum {
  const { amount, size, paid } = shapeIn(source, setting);
  const tokens = tokenize(source);
  // `итого 5.10` names no day.
  const dated = peelDay(
    tokens.filter((token) => !paid.some((part) => part.index === token.index)),
    setting.today,
  );
  const words = namingWords(dated.rest, setting);
  const account = accountSaid(words, setting);
  const isNamed = account === null && words.some((token) => !PREPOSITIONS.has(token.key));
  // `итого осталось 5000` is a balance.
  const isLeft = tokens.some((token) => token.key === "осталось");
  const isTotal =
    (!isLeft && tokens.some((token) => saysTotal(token)) && (!isNamed || beginsTotal(tokens))) ||
    (!isNamed && isAtDiscount(tokens));
  return {
    kind: isTotal || source.endsWith(":") ? "said" : isNamed ? "item" : "bare",
    size,
    // `итого в евро 15`.
    currency: amount?.currency ?? currencySaid(dated.rest, setting.held) ?? setting.bareCurrency ?? null,
    isIncome: kindOf(dated.rest, directionAbove(around, dated.rest, setting)).type !== "expense",
    isNamed,
    saysTotal: tokens.some((token) => TOTALS.has(token.key)),
    said: {
      ...dayPart(dated.said, setting),
      ...(account === null ? {} : { account }),
    },
  };
}

/** The words that say what a sum is about, besides that it is one. `В лидле 200` under a list only says where. */
function namingWords(tokens: readonly Token[], setting: Setting): readonly Token[] {
  const isDiscount = isAtDiscount(tokens);
  const isPlace = ({ key }: Token, index: number) => /^(?:во?|на)$/.test(tokens[index - 1]?.key ?? "") && isShop(key);
  return tokens.filter((token, index) => {
    if (isIdle(token, setting) || TOTALS.has(token.key) || MONEY.has(token.key) || RECEIPT.test(token.key))
      return false;
    return !isPlace(token, index) && !(isDiscount && /^(?:скидк|учетом|вычетом|после)/.test(token.key));
  });
}

/** `итого за продукты 200`, `всего в лидле 200`, while `всего за такси 250` and `вышло такси 700` are purchases. */
function beginsTotal(tokens: readonly Token[]): boolean {
  const [first, next] = tokens.filter(({ key, kind }) => kind === "word" && !/^(?:а|и|вот|все|это)$/.test(key));
  if (!TOTALS.has(first?.key ?? "")) return false;
  return /^итого?$/.test(first?.key ?? "") || /^(?:во?|из|со?|по|у)$/.test(next?.key ?? "");
}

const CHANGE = /^(?:сдач[аиу]|скидк[аиу])$/;
/** `внесено наличными 500` above `сдача 300`. */
const HANDED_OVER = wordSet("получено внесено принято дал дала дали внес внесла оплата");

/** `дал продавцу 1000, сдача 300`, `отдал 1000, вернули сдачи 300, продукты`: the price is neither of the two. */
export const GIVEN_AND_BACK =
  /(?<!\p{L})(?:от|по)?дал[аи]?(?!\p{L})[^\d\n]*\d.*?(?<!\p{L})сдач[аиу](?:\s+(?:дали|вернули|была?|мне))?\W{0,3}\d/iu;

/** `сделали скидку 200`, `скидка была 200`, `скидка по промокоду 100`. */
const GIVES_IT = /^(?:сделал|дал|был|промокод)/;
const GOT_IT = /^получил[аи]?$/;

/**
 * `скидка 50`, `скидка -10%`, `сделали скидку 200`, `сдача 300`, `дал 500, сдача 150`: nothing was bought.
 * `сдача анализов 1500` was.
 */
export function isChange(source: string, setting: Setting): boolean {
  const tokens = tokenize(source);
  // `получил скидку 200`, while `получил сдачу 50` is money that came.
  const isDiscount = tokens.some(({ key }) => key === "скидку");
  const isNaming = ({ key }: Token) =>
    !(
      CHANGE.test(key) ||
      HANDED_OVER.has(key) ||
      PREPOSITIONS.has(key) ||
      GIVES_IT.test(key) ||
      (isDiscount && GOT_IT.test(key))
    );
  const words = namingWords(tokens, setting).filter(isNaming);
  const isEmpty = words.length === 0 || accountSaid(words, setting) !== null;
  return isEmpty && namesChange(tokens) && tokens.some(({ kind }) => kind === "number");
}

/** `такси 700 оплатил бонусами`, `кофе бонусами 350`: no money was spent. `продукты 1240, 200 бонусами` has its price. */
function isInPoints(source: string, setting: Setting): boolean {
  const tokens = tokenize(source);
  const isSaid = tokens.some(({ key }) => POINTS.test(key)) && tokens.some(({ kind }) => kind === "number");
  return isSaid && !isPriced(source, setting);
}

/** `товар 1000, скидка 10%`: what was paid is still to come. `без сдачи 350` was paid. */
export function namesChange(tokens: readonly Token[]): boolean {
  return tokens.some(({ key }, index) => CHANGE.test(key) && !BESIDE_CHANGE.test(tokens[index - 1]?.key ?? ""));
}
const BESIDE_CHANGE = /^(?:без|учетом|вычетом|после)$/;

/** `товар 1000, скидка 10%, итого 900`, `куртка 10000, со скидкой 8000`: one purchase, as `товар 900`. */
export function boughtAtDiscount(text: string, setting: Setting): string | null {
  if (!/скидк/i.test(text)) return null;
  const [bought = "", ...others] = text.split(/[,;.] /);
  const last = others.at(-1) ?? "";
  const tokens = tokenize(bought);
  const [amount, other] = scanAmounts(tokens, setting.held);
  const { size, paid } = shapeIn(last, setting);
  const isAside = (part: string) => isChange(part, setting) || sumOf(part, setting)?.isNamed === false;
  if (amount === undefined || other !== undefined || paid.length === 0 || size > shapeIn(bought, setting).size)
    return null;
  if (namesChange(tokens) || isChange(last, setting) || !others.every(isAside)) return null;
  const name = joinTokens([...tokens.slice(0, amount.start), ...tokens.slice(amount.end)]);
  // `итого 900 картой`.
  const more = namingWords(tokenize(last), setting).filter(({ kind }) => kind === "word");
  const account = accountSaid(more, setting) === null ? [] : more;
  return `${name} ${joinTokens(paid)} ${joinTokens(account)}`.trim();
}

/** Refuses the lines of a receipt that are no purchases: the discount, the cash given and the change. */
function withoutChange(pieces: readonly Piece[], setting: Setting): readonly Piece[] {
  const isGiven = ({ source }: Piece) => {
    const tokens = tokenize(source);
    const words = namingWords(tokens, setting).filter(({ key }) => !HANDED_OVER.has(key));
    const isPaid = words.length === 0 || accountSaid(words, setting) !== null;
    return isPaid && isPriced(source, setting) && !tokens.some((token) => saysTotal(token));
  };
  return pieces.map((piece, index) => {
    const next = pieces[index + 1];
    const isHanded =
      next !== undefined && isGiven(piece) && /^сдач/i.test(next.source) && isChange(next.source, setting);
    const isOnlyChange = isChange(piece.source, setting) || GIVEN_AND_BACK.test(piece.source);
    const isRefused = isOnlyChange || isInPoints(piece.source, setting);
    return isHanded || (piece.asks !== true && isRefused) ? refused(piece, "not_paid") : piece;
  });
}

/** `вернули 900` above `Петя 450` and `Маша 450`: the parts came in as the whole did, and it is their total. */
function withShares(pieces: readonly Piece[], leads: boolean, setting: Setting): readonly Piece[] {
  const [head, ...parts] = pieces;
  if (!leads || head === undefined || head.source.endsWith(":") || !isPriced(head.source, setting)) return pieces;
  const { income } = shareIn(head.source, setting);
  if (income === undefined) return pieces;
  const shares = parts.map((piece): Piece => ({ ...piece, around: { ...piece.around, income } }));
  const sums = shares.map((piece) => sumOf(piece.source, setting, piece.around));
  const length = lengthOfSum(amountIn(head.source, setting), range(0, parts.length), sums);
  // `получил 5000` above `еда 3000` and `такси 2000` came in and was spent, and so may be what follows `вернули 5000`.
  const isShare = ({ source }: Piece) => tokenize(source).some((token) => isPersonDoing(token) || isPersonFrom(token));
  const isSpent = sums.slice(0, length).every((sum) => sum?.isIncome !== true);
  if (length === 0 || isSpent || (income === "refund" && !parts.slice(0, length).every(isShare))) return pieces;
  return [refused(head, "total"), ...shares.slice(0, length), ...parts.slice(length)];
}

/** `leads` when the first piece had a line to itself, as the name of a shop above its receipt. */
export function withoutTotals(given: readonly Piece[], leads: boolean, setting: Setting): readonly Piece[] {
  const pieces = withShares(withoutChange(given, setting), leads, setting);
  if (pieces.length < 2) return pieces;
  const sums = pieces.map((piece) => sumOf(piece.source, setting, piece.around));
  const result: (Piece | null)[] = [...pieces];
  const items = (from: number, to: number) =>
    range(from, to).filter((index) => {
      const piece = result[index];
      return piece != null && piece.asks !== true && mayAddUp(piece) && !readsAsMove(piece.source, setting);
    });
  const refuse = (index: number, reason: UnclearPhrase["reason"]) => {
    const piece = result[index];
    if (piece != null) result[index] = refused(piece, reason);
  };
  const settle = (index: number, covered: readonly number[], verdict: Verdict) => {
    // `зп 120000: аванс 50000, остальное 70000`: all of it came in.
    const isShared = sums[index]?.isIncome === true && covered.some((place) => sums[place]?.isIncome === true);
    const said: Surroundings = { ...(isShared ? { income: "share" } : {}), ...sums[index]?.said };
    for (const place of covered) {
      const piece = result[place];
      if (piece != null) result[place] = { ...piece, around: { ...said, ...piece.around } };
    }
    const piece = pieces[index];
    const reason = verdict === "differs" ? "total_differs" : "total_unknown";
    result[index] = verdict === "same" || piece === undefined ? null : refused(piece, reason);
  };
  /** Where the entries begin that no total has counted yet, and the last of them that is nothing but an amount. */
  let since = 0;
  let bare = -1;
  /** The entries of the total that stands just before. */
  let counted: readonly number[] = [];
  for (const [index, sum] of sums.entries()) {
    const piece = pieces[index];
    if (sum === null || piece === undefined || !mayAddUp(piece)) continue;
    // `снял 5000`, `купил продукты 3400`, `и такси 1600`: the money was moved and then spent.
    if (!sum.saysTotal && readsAsMove(piece.source, setting)) continue;
    if (sum.kind === "item") {
      // `такси туда 300`, `такси обратно 200`, `такси всего 500`.
      const others = items(since, index);
      if (sum.saysTotal && others.length > 1 && compare(sum, others, sums) === "same") refuse(index, "total");
      continue;
    }
    // `такси 500`, `600`, `1100`: where one amount stands alone, another may too.
    const isPlain = sum.kind === "bare" && bare >= since;
    if (sum.kind === "bare") bare = index;
    if (isPlain) continue;
    // `итого 200`, `картой 200`: the same money once more.
    if (sum.kind === "bare" && index === since && counted.length > 0 && isSameSum(sum, sums[index - 1])) {
      settle(index, counted, "same");
      since = index + 1;
      continue;
    }
    const next = sums.findIndex((other, place) => place > index && other !== null && other.kind !== "item");
    const before = items(since, index);
    const after = items(index + 1, next === -1 ? pieces.length : next);
    const isHead = piece.source.endsWith(":") && after.length > 0;
    const covered = before.length > 0 && !isHead ? before : after;
    // `обед 900: Петя вернул 450, Маша вернула 450`, `зп 100000: аренда 45000, вклад 55000`, `получил 5000: еда 5000`.
    const isOpposite = covered.length > 0 && covered.every((place) => sums[place]?.isIncome !== sum.isIncome);
    if (isOpposite && !isReturn(piece) && (sum.isNamed || sum.isIncome)) continue;
    // `день 1:`, `чек 2:`.
    if (isHead && isBelow(sum, covered, sums)) {
      result[index] = null;
      continue;
    }
    // `лидл 240: хлеб 90, молоко 150` above `такси 700`.
    const length = isHead ? lengthOfSum(sum, covered, sums) : 0;
    if (length > 0) {
      settle(index, covered.slice(0, length), "same");
      since = index + 1;
      continue;
    }
    const verdict = compare(sum, covered, sums);
    if (sum.kind === "bare" && (verdict !== "same" || covered.length < 2)) continue;
    const everything = items(0, index);
    if (covered.length + everything.length === 0) continue;
    settle(index, covered, verdict === "differs" ? compare(sum, everything, sums) : verdict);
    since = index + 1;
    counted = covered;
  }
  // `лидл 720` above what was bought there.
  const [first] = sums;
  const [head] = pieces;
  const others = items(1, pieces.length);
  const isTitle = leads && head !== undefined && first?.kind === "item" && items(0, 1).length > 0;
  const isAlike = isTitle && (isReturn(head) || others.every((place) => sums[place]?.isIncome === first.isIncome));
  if (isAlike && others.length > 1) {
    if (compare(first, others, sums) === "same") {
      settle(0, others, "same");
      result[0] = refused(head, "total");
    }
  }
  return result.filter((piece) => piece !== null);
}

/** `вернул 5000: Пете 3000, Коле 2000` was paid as its parts were, while `вернули 5000` and `Петя вернул` came in. */
function isReturn({ source }: Piece): boolean {
  const tokens = tokenize(source);
  return tokens.some(({ key }) => /^вернула?$/.test(key)) && !tokens.some(isPersonDoing);
}

/** A number smaller than every entry is no total of them, so it belongs to the title: `iphone 15: чехол 1500, …`. */
function isBelow(total: Sum, items: readonly number[], sums: readonly (Sum | null)[]): boolean {
  return items.length > 0 && items.every((index) => total.size < (sums[index]?.size ?? 0));
}

/** `снял 5000` only changed the place of the money, so no total counts it. */
const readsAsMove = once((source, setting) => {
  return readTransfer({ tokens: tokenize(source), tag: null, around: {} }, setting) !== null;
});

function range(from: number, to: number): readonly number[] {
  return Array.from({ length: Math.max(0, to - from) }, (_, offset) => from + offset);
}

function refused(piece: Piece, reason: UnclearPhrase["reason"]): Piece {
  return { ...piece, around: { ...piece.around, refused: reason } };
}

/** What may add up to a total. */
function mayAddUp({ around }: Piece): boolean {
  return !isTotal(around.refused) && around.refused !== "not_paid";
}

/** Whether an entry was refused because it is a total. */
export function isTotal(reason: UnclearPhrase["reason"] | undefined): boolean {
  return reason === "total" || reason === "total_differs" || reason === "total_unknown";
}

function isSameSum(sum: Sum, other: Sum | null | undefined): boolean {
  return other != null && Math.abs(sum.size - other.size) < 0.005 && sum.currency === other.currency;
}

/** How many of the first `items` make a total together. 0 when they never do. */
function lengthOfSum(total: Sum, items: readonly number[], sums: readonly (Sum | null)[]): number {
  let size = 0;
  for (const [place, index] of items.entries()) {
    const sum = sums[index] ?? null;
    if (sum === null || sum.currency !== total.currency) return 0;
    size += sum.size;
    if (place > 0 && Math.abs(size - total.size) < 0.005) return place + 1;
  }
  return 0;
}

type Verdict = "same" | "differs" | "unknown";

/** Entries without a price or in several currencies do not add up, so nothing can be said about their total. */
function compare(total: Sum, items: readonly number[], sums: readonly (Sum | null)[]): Verdict {
  const counted = items.map((index) => sums[index] ?? null);
  if (counted.some((item) => item === null || item.currency !== total.currency)) return "unknown";
  const add = (sign: number) =>
    counted.reduce((sum, item) => sum + (item === null ? 0 : item.isIncome ? sign * item.size : item.size), 0);
  // Money that came in may be added, taken away or left out.
  const same = [1, -1, 0].some((sign) => Math.abs(Math.abs(add(sign)) - total.size) < 0.005);
  return same ? "same" : "differs";
}

/** Cuts the total off the end of a line: `хлеб 90, молоко 150, итого 240`, `кофе 250, 700 такси, 950 всего`. */
export function cutTotal(text: string, setting: Setting): { readonly list: string; readonly total: string } | null {
  const tokens = tokenize(text);
  const lastOf = (isIt: (token: Token) => boolean) =>
    tokens.reduce((last, token, index) => (isIt(token) ? index : last), -1);
  const word = lastOf((token) => saysTotal(token));
  const comma = lastOf((token) => token.key === ",");
  if (word < 1) return null;
  const own = tokens.slice(comma < word ? comma + 1 : 0, word);
  const isPricedApart = own.some((token) => token.kind === "number");
  // `кофе = 250, обед = 900`, `обед 500, кофе 200, ужин вместе 900`: these are names with their prices.
  const names = namingWords(own, setting).filter((token) => !PREPOSITIONS.has(token.key));
  if (!isPricedApart && names.length > 0 && accountSaid(names, setting) === null) return null;
  const isPart = ({ key }: Token) => TOTALS.has(key) || RECEIPT.test(key) || /^(?:в|к|все)$/.test(key);
  let start = isPricedApart || comma > word || comma === -1 ? word : comma + 1;
  while (start > 0 && tokens.slice(start - 1, start).some(isPart)) start -= 1;
  const total = joinTokens(tokens.slice(start));
  const list = joinTokens(tokens.slice(0, start)).replace(/[\s,.;(-]+$/u, "");
  return sumOf(total, setting)?.kind === "said" ? { list, total } : null;
}

/** An amount with a colon after it is a total even when it differs, and any other only when the sum is right. */
type Head = { readonly total: string; readonly list: string; readonly isSure: boolean };

/** `лидл 720: хлеб 90, …`, `потратил 950 - кофе 250 и такси 700`, `потратил 950 на кофе 250 и такси 700`. */
export function cutHead(text: string, setting: Setting): Head | null {
  const mark = /:(?= )| (?:[-–—]|на)(?= )/iu.exec(text);
  // `15.3: кофе 250` begins with a day.
  if (mark === null || /^\d{1,2}[./]\d{1,2}$/.test(text.slice(0, mark.index))) return null;
  const isSure = mark[0] === ":";
  const total = `${text.slice(0, mark.index)}:`;
  return isPriced(total, setting) ? { total, list: text.slice(mark.index + mark[0].length).trim(), isSure } : null;
}

export function isHeadOf({ total, isSure }: Head, entries: readonly string[], setting: Setting): boolean {
  if (!isSure) return addsUp(total, entries, setting);
  const sums = entries.map((source) => sumOf(source, setting));
  return !isBelow(amountIn(total, setting), range(0, sums.length), sums);
}

/** Whether an amount is what the entries make together: `240` after `хлеб 90` and `молоко 150`. */
export function addsUp(total: string, entries: readonly string[], setting: Setting): boolean {
  const sums = entries.map((source) => amountIn(source, setting));
  return sums.length > 1 && compare(amountIn(total, setting), range(0, sums.length), sums) === "same";
}

/** The amount of `итого 3400` without the word. Null for a line that is not a total. */
export function amountOfTotal(line: string, setting: Setting): string | null {
  if (sumOf(line, setting)?.kind !== "said") return null;
  const isLeading = (token: Token | undefined) =>
    token !== undefined && (TOTALS.has(token.key) || RECEIPT.test(token.key));
  return joinTokens(
    tokenize(line).filter(
      (token, index, all) =>
        !isLeading(token) &&
        !/^[:=-]$/.test(token.key) &&
        !(/^(?:в|к|по)$/.test(token.key) && isLeading(all[index + 1])),
    ),
  );
}
