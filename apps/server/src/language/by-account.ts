import { type Candidate, scanAmounts } from "./amounts.js";
import { currencyWord, hasCoins } from "./currencies.js";
import { peelDay } from "./dates.js";
import { add, compare, type Decimal, divide, multiply, whole, written } from "./decimals.js";
import { type Surroundings, wholeAccount } from "./entries.js";
import { isAccountWord, looksLikeAdjective } from "./forms.js";
import { dayPart } from "./headings.js";
import { kindOf } from "./kinds.js";
import { isAnyAccount, isBankName, isCashWord, isPaidWith, type Setting } from "./setting.js";
import { carryOver, SAVED, shapeOf, sizeOf } from "./shapes.js";
import { findPhrase, joinTokens, type Token, tokenize, without } from "./tokens.js";
import { readTransfer } from "./transfers.js";
import { FILLERS, MONEY, PREPOSITIONS } from "./words.js";

const LONGEST = 200;
const MARK = /^(?:[,;:.=+–—-]|и|а|плюс)$/;
const FROM = /^(?:с|со|из)$/;
/** `на карте`, `в наличных`: where the money is, while `на карту` is where it goes. */
const KEPT_IN = /(?:[еи]|ой|ых|счету)$/;
/** `обед 1200, из них 500 налом и 700 картой`. */
const OF_THEM = [
  ["из", "них"],
  ["из", "которых"],
  ["в", "том", "числе"],
];
const HOLDS = /^(?:балансы?|остат(?:ок|ки)|остал(?:ось|ся|ась|ись)|сейчас|теперь|есть|у|меня|нас|счета|счетах)$/;

type Tokens = readonly Token[];
/** The accounts, and whether the money came in. */
type Told = Setting & { readonly isIncome: boolean };
type Shares = {
  /** What stands before the first of them. */
  readonly lead: Tokens;
  readonly parts: readonly Tokens[];
  /** The account of each part. */
  readonly accounts: readonly Tokens[];
};

/**
 * Amounts that each have an account of their own. `продукты 500 налом 700 картой` is one purchase paid twice, and
 * `карта 45000 наличные 12000` is what each account holds.
 */
export function cutByAccount(
  text: string,
  setting: Setting,
): { readonly parts: readonly string[]; readonly said: Surroundings } | null {
  const dated = peelDay(tokenize(text), setting.today, hasCoins(setting.bareCurrency));
  if (setting.accounts.length === 0 || dated.several) return null;
  const tokens = OF_THEM.reduce(dropPhrase, dated.rest);
  if (tokens.length > LONGEST || tokens.some((token) => token.kind === "tag")) return null;
  const amounts = scanAmounts(tokens, setting.held).filter((item) => !item.weak);
  // `карта -5000 наличные +5000` moves the money.
  const isMove = amounts.some((item) => item.sign === "+");
  const isIncome = kindOf(tokens).type !== "expense";
  const shares = amounts.length < 2 || isMove ? null : sharesOf(tokens, amounts, { ...setting, isIncome });
  if (shares === null) return null;
  const said = dayPart(dated.said, setting);
  const { lead, parts, accounts } = shares;
  const isPaidFrom = (words: Tokens) => words.some((token) => FROM.test(token.key) || isPaidWith(token, setting));
  const words = lead.filter(({ kind }) => kind !== "emoji");
  const isHeld = words.every((token) => isMark(token) || HOLDS.test(token.key) || MONEY.has(token.key));
  if (isHeld && !isIncome && (words.length > 0 || !accounts.every(isPaidFrom))) {
    if (accounts.some((words) => FROM.test(words[0]?.key ?? ""))) return null;
    return { parts: parts.map(joinTokens), said: { ...said, sets: "balance" } };
  }
  const purchase = purchaseIn(lead, amounts);
  const isOther = ([word]: Tokens) => (isPlace(word) && !isIncome) || currencyWord(word) !== null;
  if (purchase === null || accounts.some(isOther)) return null;
  // `снял 5000 с карты и 3000 со сбера` is two moves, `перевел 5000 карта 4900 наличные` is one.
  const moves = !isIncome && readTransfer({ tokens: tokenize(text), tag: null, around: {} }, setting) !== null;
  if (moves && !accounts.every((words) => FROM.test(words[0]?.key ?? ""))) return null;
  const sources = parts.map((part) => joinTokens([...purchase, ...part]));
  const shapes = sources.map((source) => shapeOf(source, setting));
  return { parts: carryOver(sources, shapes) ?? sources, said };
}

const TOTAL = String.raw`(^|, )([^,;:()]{0,60}?\d[^,;:()]{0,40}?)`;
const PART = "([^,;:()]{3,60}?)";
const REST = ",? (?:а |и )?(?:остальн(?:ое|ые)|остаток) ([^,;:()]{3,40}?)";
/** With the start, the purchase, its part and how the rest was paid as groups. */
const PAID_APART = [
  String.raw`${TOTAL}[,:]? \(?(?:из них|из которых|в том числе|часть|(?=половин[ау] )) ?${PART}\)?(?:${REST})?(?=$|, )`,
  `${TOTAL}[,:]? ${PART}${REST}(?=$|, )`,
  String.raw`${TOTAL} \(${PART}\)(?=$|, )`,
].map((source) => new RegExp(source, "giu"));

/**
 * `лидл 4000, из них 1500 наличными, остальное картой` as `лидл 1500 наличными, лидл 2500 картой`: only a part of the
 * total went from the account said with it. Other texts stay as they are.
 */
export function withParts(text: string, setting: Setting): string {
  if (setting.accounts.length === 0 || !/из них|из которых|в том числе|часть|половин|остальн|остаток|\(/i.test(text)) {
    return text;
  }
  return PAID_APART.reduce((line, pattern) => {
    return line.replace(pattern, (all, start: string, total: string, part: string, rest?: string) => {
      const parts = partsOf(total, part, typeof rest === "string" ? rest : null, setting);
      return parts === null ? all : `${start}${parts.join(", ")}`;
    });
  }, text);
}

function partsOf(total: string, part: string, rest: string | null, setting: Setting): readonly string[] | null {
  const { amount, tokens, paid, payer, said } = shapeOf(total, setting);
  const told = { ...setting, isIncome: kindOf(tokens).type !== "expense" };
  const inside = tokenize(part);
  const [first, other] = scanAmounts(inside, setting.held);
  const isHalf = first === undefined && /^половин[ау]$/.test(inside[0]?.key ?? "");
  if (amount === null || other !== undefined || said.every((token) => payer.includes(token))) return null;
  const value = isHalf ? divide(amount.value, 2n) : (first?.value ?? null);
  const by = trimmed(first === undefined ? inside.slice(1) : without(inside, first.start, first.end));
  if (value === null || compare(value, amount.value) >= 0 || !isAccount(by, told)) return null;
  if ((first?.currency ?? amount.currency) !== amount.currency) return null;
  if (rest !== null && !isAccount(tokenize(rest), told)) return null;
  const name = joinTokens(tokens.filter((token) => !paid.includes(token) && !payer.includes(token)));
  const sumOf = (sum: Decimal, account: string) => [name, written(sum), amount.currency, account].join(" ").trim();
  const left = add(amount.value, multiply(value, whole(-1)));
  const others = rest ?? (joinTokens(payer) || besides(by, told));
  return [sumOf(value, joinTokens(by)), sumOf(left, others)];
}

/** What the rest was paid with when nobody says: a card beside cash, cash beside a card. */
function besides(by: Tokens, { isIncome }: Told): string {
  const [name] = by.slice(-1);
  if (isCashWord(name?.key ?? "")) return isIncome ? "на карту" : "картой";
  return /^(?:карт|безнал)/.test(name?.key ?? "") ? "наличными" : "";
}

/** The accounts stand after the amounts, `500 налом 700 картой`, or before them, `налом 500 картой 700`. */
function sharesOf(tokens: Tokens, amounts: readonly Candidate[], setting: Told): Shares | null {
  const starts = amounts.map((item) => item.start);
  const after = amounts.map((item, index) => trimmed(tokens.slice(item.end, starts[index + 1])));
  const own = countAtEnd(after, (words) => isAccount(words, setting));
  if (own > 1) return cutAt(tokens, starts.slice(-own), after.slice(-own), tokens.length);

  const ends = amounts.map((item, index) => {
    // `нал 12000 евро 300`: this `евро` is the account with 300, while `рублей` and `долларов` are counted.
    const next = amounts[index + 1];
    const swallowed =
      item.end === next?.start && next.currency === null && /(?:о|ы|и|r|d)$/.test(tokens[item.end - 1]?.key ?? "");
    return item.end - (swallowed && item.currency !== null ? 1 : 0);
  });
  const last = ends.at(-1) ?? 0;
  if (trimmed(tokens.slice(last)).length > 0) return null;
  const before = amounts.map((item, index) => trimmed(tokens.slice(ends[index - 1] ?? 0, item.start)));
  const whole = countAtEnd(before, (words) => isAccount(words, setting));
  // Only the first of them has other words before the account.
  const opened = accountAtEnd(before[before.length - whole - 1] ?? [], setting);
  const accounts = [...(opened === null ? [] : [opened]), ...before.slice(before.length - whole)];
  if (accounts.length < 2) return null;
  const places = accounts.map(([word]) => (word === undefined ? -1 : tokens.indexOf(word)));
  return cutAt(tokens, places, accounts, last);
}

function cutAt(tokens: Tokens, starts: readonly number[], accounts: readonly Tokens[], end: number): Shares {
  const parts = starts.map((start, index) => trimmed(tokens.slice(start, starts[index + 1] ?? end)));
  return { lead: tokens.slice(0, starts[0]), parts, accounts };
}

function countAtEnd<Item>(items: readonly Item[], fits: (item: Item) => boolean): number {
  const other = [...items].reverse().findIndex((item) => !fits(item));
  return other === -1 ? items.length : other;
}

function accountAtEnd(words: Tokens, setting: Told): Tokens | null {
  const start = words.findIndex((_, index) => isAccount(words.slice(index), setting));
  return start === -1 ? null : words.slice(start);
}

/** `налом`, `с карты`, `на карте`, `интеза`: an account and nothing else, even one that nobody has added yet. */
function isAccount(words: Tokens, setting: Told): boolean {
  const [first, second] = words;
  if (first === undefined || words.length > 4) return false;
  // `зарплата 90000 на карту, 30000 наличными`, while `на вклад` the money is put later.
  const isReached = KEPT_IN.test(second?.key ?? "") || (setting.isIncome && !SAVED.test(second?.key ?? ""));
  if (isPlace(first) && !isReached) return false;
  const name = FROM.test(first.key) || isPlace(first) ? words.slice(1) : words;
  const last = name.at(-1);
  if (last === undefined) return false;
  const isNamed = isAccountName(last) || currencyWord(last) !== null;
  return wholeAccount(name, setting) !== null || (isNamed && name.slice(0, -1).every(isPartOfName));
}

function isAccountName({ key }: Token): boolean {
  return isAnyAccount(key) || isAccountWord(key) || isCashWord(key) || isBankName(key);
}

function isPartOfName(token: Token): boolean {
  return isAccountName(token) || looksLikeAdjective(token.key);
}

function isPlace(token: Token | undefined): boolean {
  return token?.key === "на" || token?.key === "в";
}

/**
 * What was paid for, without the total: `обед 1200, из них 500 налом и 700 картой`. Null when the words before the
 * first account are about something else.
 */
function purchaseIn(lead: Tokens, amounts: readonly Candidate[]): Tokens | null {
  const inside = amounts.filter((item) => item.end <= lead.length);
  const [total] = inside;
  const paid = amounts.slice(inside.length).reduce((sum, item) => sum + sizeOf(item), 0);
  if (inside.length > 1 || (total !== undefined && Math.abs(sizeOf(total) - paid) > 0.001)) return null;
  const words = trimmed(total === undefined ? lead : without(lead, total.start, total.end));
  const isOther = (token: Token) => HOLDS.test(token.key) || isAccountName(token);
  return words.some(isOther) || PREPOSITIONS.has(words.at(-1)?.key ?? "") ? null : words;
}

function dropPhrase(tokens: Tokens, phrase: readonly string[]): Tokens {
  const start = findPhrase(tokens, phrase);
  return start === -1 ? tokens : without(tokens, start, start + phrase.length);
}

/** Without the commas and `и` around it. */
function trimmed(tokens: Tokens): Tokens {
  const start = tokens.findIndex((token) => !MARK.test(token.key));
  return start === -1 ? [] : tokens.slice(start, tokens.length - countAtEnd(tokens, (token) => MARK.test(token.key)));
}

function isMark(token: Token): boolean {
  return MARK.test(token.key) || FILLERS.has(token.key);
}
