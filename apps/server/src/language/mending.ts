import { type Candidate, chooseAmount, scanAmounts } from "./amounts.js";
import { currencyWord } from "./currencies.js";
import { dayAt } from "./dates.js";
import { roughly } from "./decimals.js";
import { isAccountWord } from "./forms.js";
import { isKnownThing } from "./goods.js";
import { needsBreak, openingEnd, pastSeparators, SEPARATOR } from "./openings.js";
import { accountAt, isBankName, isByMeans, isCashWord, type Setting } from "./setting.js";
import { joinTokens, type Token, tokenize } from "./tokens.js";

/**
 * A line that corrects itself: `кофе 350, точнее 450`, `кофе 350 вчера, ой, позавчера`, `такси 800 картой, нет,
 * наличными`. What is said after `точнее`, `ой`, `нет` takes the place of what was said before in the same line.
 */

/** A sum, a day or an account within a line. */
type Part = {
  readonly kind: "amount" | "day" | "account";
  readonly start: number;
  readonly end: number;
  readonly amount: Candidate | null;
  /** `с карты`, `картой` and `на карту`: which side of a transfer it is. */
  readonly side: "from" | "to" | null;
};

/**
 * The line as it was meant, and `unclear` when it is not clear what was taken back. Null for a line that takes nothing
 * back.
 */
export function mendedLine(tokens: readonly Token[], setting: Setting): readonly Token[] | "unclear" | null {
  const first = openingEnd(tokens, 0, setting);
  for (let index = first + 1; index < tokens.length - 1; index += 1) {
    const start = openingEnd(tokens, index, setting);
    if (start === index || start === tokens.length) continue;
    const head = tokens.slice(0, endOfHead(tokens, index));
    const parts = partsIn(head, setting);
    const follows = tokens[index - 1]?.kind !== "word" || parts.at(-1)?.end === index;
    if (needsBreak(tokens[index]) && !follows) continue;
    const tail = tokens.slice(start);
    const mended = mendedAt(head, parts, tail, setting) ?? renamedAt(head, parts, tail);
    if (mended !== null) return mended;
  }
  return null;
}

/** `кофе 350, точнее чай`: another name for the same price. */
function renamedAt(head: readonly Token[], parts: readonly Part[], tail: readonly Token[]): readonly Token[] | null {
  const isFree = (_: Token, index: number) => !parts.some(({ start, end }) => index >= start && index < end);
  const start = head.findIndex(isFree);
  const name = head.slice(start, parts.find((part) => part.start > start)?.start);
  const isOneName = start !== -1 && head.filter(isFree).length === name.length;
  const isPriced = parts.filter(({ kind }) => kind === "amount").length === 1;
  const isWord = ({ kind }: Token) => kind === "word";
  if (!isOneName || !isPriced || !name.every(isWord) || !tail.every(isWord)) return null;
  // `кофе 350, ой, сахар забыл` tells something else.
  if (!tail.every(({ key }) => isKnownThing(key))) return null;
  return [...head.slice(0, start), ...tail, ...head.slice(start + name.length)];
}

/**
 * `кофе 350 не вчера, а позавчера`, `такси 800 наличными, а не картой`: the line with the day or the account that it
 * affirms. Without another one, `кофе 350 не картой`, it stays unclear. Null for a line that denies neither.
 */
export function affirmedLine(tokens: readonly Token[], setting: Setting): readonly Token[] | "unclear" | null {
  const not = tokens.findIndex(({ key }) => key === "не");
  if (not === -1) return null;
  const parts = partsIn(tokens, setting);
  const denied = parts.find(({ start }) => start === not + 1);
  if (denied === undefined || denied.kind === "amount" || !parts.some(({ kind }) => kind === "amount")) return null;
  const isPart = (index: number) => parts.some(({ start, end }) => index >= start && index < end);
  // `не вчера, а позавчера 350` names nothing, so it is about an entry that is there.
  if (!tokens.some(({ kind, key }, index) => kind === "word" && !isPart(index) && !/^(?:не|а|но)$/.test(key)))
    return null;
  const isOther = (part: Part) => part !== denied && part.kind === denied.kind;
  // `перевёл с карты не на вклад, а на наличные` has three accounts.
  if (!parts.some((part) => isOther(part) && (part.side === denied.side || part.side === null))) return "unclear";
  const isLink = (token: Token | undefined) => /^(?:а|но|[,-])$/.test(token?.key ?? "");
  let [start, end] = [not, denied.end];
  while (isLink(tokens[start - 1])) start -= 1;
  while (isLink(tokens[end])) end += 1;
  return [...tokens.slice(0, start), ...tokens.slice(end)];
}

function endOfHead(tokens: readonly Token[], index: number): number {
  let end = index;
  while (end > 0 && SEPARATOR.test(tokens[end - 1]?.key ?? "")) end -= 1;
  return end;
}

/** What a text says when it is nothing but sums, days and accounts: `вчера наличными`. Null for any other text. */
export function onlyParts(tokens: readonly Token[], setting: Setting): readonly Part["kind"][] | null {
  const parts = partsIn(tokens, setting);
  const isPart = (_: Token, index: number) => parts.some(({ start, end }) => index >= start && index < end);
  const isWhole = tokens.every((token, index) => token.kind === "mark" || isPart(token, index));
  return isWhole ? parts.map(({ kind }) => kind) : null;
}

export function partsIn(tokens: readonly Token[], setting: Setting): readonly Part[] {
  const amounts = scanAmounts(tokens, setting.held);
  const parts: Part[] = [];
  for (let index = 0; index < tokens.length; ) {
    const part = partAt(tokens, index, amounts, setting);
    if (part !== null) parts.push(part);
    index = part?.end ?? index + 1;
  }
  return parts;
}

function partAt(tokens: readonly Token[], index: number, amounts: readonly Candidate[], setting: Setting): Part | null {
  const token = tokens[index];
  if (token === undefined || token.kind === "mark" || token.kind === "emoji") return null;
  const amount = amounts.find(({ start }) => start === index) ?? null;
  const lead = /^(?:за|во?)$/.test(token.key) ? 1 : 0;
  const day = dayAt(tokens, index, setting.today) ?? (lead === 1 ? dayAt(tokens, index + 1, setting.today) : null);
  // `5.10` is a day only beside a sum, and `билет на завтра` says what was bought.
  const isPrice = amount !== null && amounts.length === 1 && day?.end === index + 1;
  if (day !== null && !isPrice && !/^(?:на|до|от|с|по|после|перед)$/.test(tokens[index - 1]?.key ?? "")) {
    return { kind: "day", start: index, end: day.end, amount: null, side: null };
  }
  if (amount !== null) return { kind: "amount", start: index, end: amount.end, amount, side: null };
  return accountPartAt(tokens, index, setting);
}

function accountPartAt(tokens: readonly Token[], index: number, setting: Setting): Part | null {
  const lead = tokens[index]?.key ?? "";
  const from = /^(?:со?|из|по)$/.test(lead);
  const place = from || /^(?:на|во?)$/.test(lead) ? index + 1 : index;
  const said = tokens[place];
  if (said?.kind !== "word") return null;
  const named = accountAt(tokens, place, setting);
  // `кофе с молоком` is paid with nothing.
  const byMeans = isByMeans(said, setting) && (named !== null || isCashWord(said.key) || isAccountWord(said.key));
  // `450 евро` says the currency, and `с евро` the account.
  if (place === index && currencyWord(said) !== null && !byMeans) return null;
  const isNew = byMeans || (from && isBankName(said.key));
  const end = named?.end ?? (isNew ? place + 1 : null);
  const side = from || byMeans ? "from" : place > index ? "to" : null;
  return end === null ? null : { kind: "account", start: index, end, amount: null, side };
}

/** Puts what `tail` begins with in the place of what it takes back. Null when it begins with something else. */
function mendedAt(
  head: readonly Token[],
  parts: readonly Part[],
  tail: readonly Token[],
  setting: Setting,
): readonly Token[] | "unclear" | null {
  const places = new Map<Part, readonly Token[]>();
  const added: Token[] = [];
  let end = 0;
  for (const part of leadingParts(tail, setting)) {
    const said = tail.slice(part.start, part.end);
    const last = parts.at(-1);
    // `5 ноября, точнее 6`.
    const isDay = last !== undefined && endsWithDate(head, last) && isDayNumber(said);
    const old = isDay ? last : takenBack(part, head, parts, setting);
    if (old === "unclear") return old;
    if (old === undefined && part.kind === "amount") break;
    end = part.end;
    if (old === undefined) {
      added.push(...said);
      continue;
    }
    const put = inPlaceOf(head.slice(old.start, old.end), old, said, part);
    if (put === null) return "unclear";
    places.set(old, put);
  }
  if (end === 0) return null;
  const rest = tail.slice(end);
  // `кофе 350, ой, 120 булка` and `вчера кофе 350, ой, сегодня булка 120` go on with another entry.
  const [next] = rest;
  const goesOn = next?.kind === "word" && parts.some(({ kind }) => kind === "amount");
  if (goesOn && (isKnownThing(next.key) || scanAmounts(rest, setting.held).length > 0)) return null;
  const kept = head.flatMap((token, index) => {
    const part = parts.find((item) => places.has(item) && index >= item.start && index < item.end);
    return part === undefined ? [token] : index === part.start ? (places.get(part) ?? []) : [];
  });
  // Cut anew: `евро` has moved behind the new number.
  return tokenize(joinTokens([...kept, ...added, ...rest]));
}

/** The sums, days and accounts a text begins with: `позавчера наличными`. */
function leadingParts(tokens: readonly Token[], setting: Setting): readonly Part[] {
  const parts: Part[] = [];
  for (const part of partsIn(tokens, setting)) {
    if (part.start !== pastSeparators(tokens, parts.at(-1)?.end ?? 0)) break;
    parts.push(part);
  }
  return parts;
}

/** `кофе 350 5 ноября`, but not `кофе 3 вчера`. */
function endsWithDate(tokens: readonly Token[], last: Part): boolean {
  return last.kind === "day" && last.end === tokens.length && tokens.slice(last.start).some(isNumber);
}

const isNumber = ({ kind }: Token) => kind === "number";

/** `6`, `6.11`: a day where the words before it end with a date. */
function isDayNumber(said: readonly Token[]): boolean {
  const [only, other] = said;
  return other === undefined && /^(?:[12]?\d|3[01])(?:[./]\d{1,2})?$/.test(only?.key ?? "");
}

/** What of the line this part replaces. */
function takenBack(
  part: Part,
  head: readonly Token[],
  parts: readonly Part[],
  setting: Setting,
): Part | "unclear" | undefined {
  const same = parts.filter(({ kind }) => kind === part.kind);
  if (part.kind === "amount") return amountTakenBack(part, head, same, setting);
  if (part.kind === "day" || same.length < 2) return same.at(-1);
  // `с карты на наличные 5000, точнее на вклад`.
  const [only, other] = same.filter(({ side }) => side === part.side);
  return other === undefined ? (only ?? "unclear") : "unclear";
}

function amountTakenBack(
  { amount }: Part,
  head: readonly Token[],
  amounts: readonly Part[],
  setting: Setting,
): Part | undefined {
  // `обменял 100 евро на 11700 динар, точнее 110 евро`.
  const alike = amounts.filter((old) => old.amount?.currency === amount?.currency && amount?.currency !== null);
  if (alike.length > 0) return alike.at(-1);
  // `пицца 900 на 3, точнее 950`, and of a list the last entry.
  const comma = head.map(({ key }) => key).lastIndexOf(",");
  const start = amounts.some((old) => old.start > comma) ? comma + 1 : 0;
  const clause = head.slice(start);
  const choice = chooseAmount(clause, scanAmounts(clause, setting.held));
  const chosen = choice.type === "amount" ? choice.candidate.start + start : -1;
  return amounts.find((old) => old.start === chosen) ?? amounts.at(-1);
}

/** The new words, with what still holds of the old ones: the currency, the month. Null when that would be a guess. */
function inPlaceOf(words: readonly Token[], old: Part, said: readonly Token[], part: Part): readonly Token[] | null {
  const [only, other] = said;
  const number = words.findIndex(isNumber);
  const isBare = only !== undefined && isNumber(only) && other === undefined;
  const besideOld = [...words.slice(0, number), ...said, ...words.slice(number + 1)];
  if (old.kind === "day" && part.kind === "amount") return /\D/.test(only?.key ?? "") ? said : besideOld;
  if (old.kind !== "amount" || old.amount === null || part.amount === null) return said;
  if (part.amount.currency !== null) return said;
  const [was, is] = [roughly(old.amount.value), roughly(part.amount.value)];
  const inThousands = number !== -1 && Number(words[number]?.key.replace(",", ".")) !== was;
  // `2к, точнее 3`, while `2к, точнее 2500` says the whole sum, and `2000, точнее 3`: three what?
  if (is * FAR_LESS < was) return inThousands && isBare ? besideOld : null;
  return [...said, ...words.filter((token) => currencyWord(token) !== null)];
}

/** A price corrected in the same breath is of the same order. */
const FAR_LESS = 50;
