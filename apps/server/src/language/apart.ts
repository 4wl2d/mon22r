import { isVerb } from "./clauses.js";
import { isPersonDoing, isPersonTo } from "./forms.js";
import { isKnownThing, isUsedUp } from "./goods.js";
import { kindOf, PART } from "./kinds.js";
import type { Setting } from "./setting.js";
import { hasWord, joinTokens, type Token, tokenize } from "./tokens.js";
import { readTransfer } from "./transfers.js";
import { DEBTS, FILLERS, GIVING_VERBS, INCOME_NOUNS, isSpendingVerb, TO_ME } from "./words.js";

/**
 * Money that went the other way is another entry, even inside of one: `обед 1800 (Петя вернул 900)`,
 * `зп 120000, из них 30000 на вклад`, `кофе 350 + 120000 зп`, `ужин 4500, половину вернул Саша`.
 */
export function cutApart(text: string, setting: Setting): readonly string[] {
  if (!/\d/.test(text)) return [text];
  return cutPluses(text)
    .flatMap((part) => cutInside(part, setting))
    .flatMap((part) => cutShare(part.replace(/ \(([^()\d]*)\)/g, unwrapped)));
}

const hasNumber = (tokens: readonly Token[]) => tokens.some((token) => token.kind === "number");
const hasWords = (tokens: readonly Token[]) => tokens.some((token) => token.kind === "word");

/** After a comma the plus only begins another part of the list. */
const PLUS = /(?<![,|;] ?)(?: ?\+ ?| плюс )(?=\d)/gi;

const PLUS_LEFT = / ?(?:\+|плюс) ?$/i;

/** `кофе 350 + 120000 зп`, while `обед 900+100 чаевых` and `зп 100000 + 20000 за переработку` add up. */
function cutPluses(text: string): readonly string[] {
  const parts: string[] = [];
  let start = 0;
  let last = 0;
  let told: readonly Token[] = [];
  /** The plus belongs to the number after it: `обед 900 +5000 мама`. */
  let isSigned = false;
  for (const place of [...text.matchAll(PLUS), { index: text.length, 0: "" }]) {
    const next = tokenize(text.slice(last, place.index));
    const isNamed = hasNumber(next) && hasWords(next);
    if (isNamed && told.length > 0 && (goesOtherWay(told, next) || (isSigned && isFromPerson(next)))) {
      parts.push(text.slice(start, last).replace(PLUS_LEFT, ""));
      start = isFromPerson(next) ? last - 1 : last;
    }
    if (isNamed) told = next;
    last = place.index + place[0].length;
    isSigned = place[0] === " +";
  }
  return [...parts, text.slice(start)];
}

/** `5000 мама`. */
function isFromPerson(tokens: readonly Token[]): boolean {
  const [person, ...others] = tokens.filter((token) => token.kind === "word");
  return isPersonDoing(person) && others.length === 0;
}

/** `350 кофе` after `зп 120000`, and `120000 зп` after `кофе 350`. */
function goesOtherWay(before: readonly Token[], next: readonly Token[]): boolean {
  const [was, is] = [kindOf(before).type, kindOf(next).type];
  if (was === "expense") return is !== "expense";
  const [thing] = next.filter((token) => token.kind === "word");
  return was === "income" && is === "expense" && thing !== undefined && isUsedUp(thing.key) && !/^чаев/.test(thing.key);
}

const OF_IT = "(?:из|с) (?:них|не[её])|из (?:него|котор(?:ых|ой|ого))";
/** `(Петя вернул 900)`, `, из них 30000 на вклад`, `, снял из них 20000`. */
const INSIDE = new RegExp(
  String.raw` ?\(([^()]*\d[^()]*)\)|(?:,?|, (\p{L}+)) (?:${OF_IT}) ([^,;()]*\d[^,;()]*)`,
  "giu",
);
const ITS_LEAD = new RegExp(`^(?:${OF_IT}) `, "i");

/** Cuts out what stands in brackets or after `из них`, when it tells of other money. */
function cutInside(text: string, setting: Setting): readonly string[] {
  const parts: string[] = [];
  let start = 0;
  for (const found of text.matchAll(INSIDE)) {
    const inner = (found[1] ?? [found[2], found[3]].filter((part) => part !== undefined).join(" ")).replace(
      ITS_LEAD,
      "",
    );
    const outer = text.slice(start, found.index);
    if (!isOther(outer.slice(outer.lastIndexOf(", ") + 1), inner, setting)) continue;
    // `обед 1800 (вернули 300)`: the list knows what was given back.
    if (/^(?:\S+ )?вернули(?: \S+)?$/i.test(inner)) parts.push(`${outer}, ${inner}`);
    else parts.push(outer, inner);
    start = found.index + found[0].length;
  }
  if (parts.length === 0) return [text];
  const rest = text.slice(start).replace(/^(?:,| и)? /, "");
  if (hasNumber(tokenize(rest))) return [...parts, rest];
  // `обед 1800 (Петя вернул 900) вчера`.
  return rest === "" ? parts : [...parts.slice(0, -2), `${parts.at(-2) ?? ""} ${rest}`, ...parts.slice(-1)];
}

/** `Петя вернул 900` inside a purchase, `30000 на вклад` inside pay. `чаевые 200` and `было 2000` only explain. */
function isOther(outer: string, inner: string, setting: Setting): boolean {
  const [around, said] = [tokenize(outer), tokenize(inner)];
  if (!hasNumber(around) || !hasWords(around) || !hasWords(said)) return false;
  const moves = (tokens: readonly Token[]) => readTransfer({ tokens, tag: null, around: {} }, setting) !== null;
  const paid = said.some(({ key }) => isSpendingVerb(key) || GIVING_VERBS.has(key));
  const [own, other] = [kindOf(around).type, kindOf(said).type];
  if (said.some(({ key }) => SETTLED.test(key)) && said.some(isPersonDoing)) return true;
  if (own === "income" || moves(around)) return moves(said) || (paid && other === "expense");
  return other !== own && (said.some(isVerb) || kindOf([...around, ...said]).type !== own);
}

const SETTLED = /^(?:верн(?!увш)|возвра[тщ]|возмест|компенсир|отда|скин|перев[ео]|доплат)/;

/** What the person did with a part of the pay. */
const KEPT = /^(?:снял|отложил|положил|перев[её]л|потратил)[аи]?$/;

/** `ужин 3000 (половину вернул Петя)` is the same with a comma. */
function unwrapped(whole: string, inner: string, place: number, text: string): string {
  const before = text.slice(text.lastIndexOf(", ", place) + 1, place);
  return settledIn(before, inner) === null ? whole : `, ${inner}`;
}

/** `ужин 4500, половину вернул Саша, такси 700`: how much came back is not said, so it has to be asked. */
function cutShare(text: string): readonly string[] {
  const [first = "", ...rest] = text
    .split(/(, | и (?=[^,]{0,40}\d))/)
    .flatMap((part, index) => (index % 2 === 0 ? withoutShare(part) : [part]));
  const priced = rest.map((part) => /\d/.test(part)).lastIndexOf(true);
  const parts = [first];
  let isSettled = false;
  for (let index = 1; index < rest.length; index += 2) {
    const segment = rest[index] ?? "";
    const settled = settledIn(`${rest[index - 4] ?? ""}, ${rest[index - 2] ?? first}`, segment);
    const last = parts.length - 1;
    if (settled !== null) parts.push(settled);
    else if (!isSettled) parts[last] += `${rest[index - 1] ?? ""}${segment}`;
    else if (index <= priced) parts.push(segment);
    // `ужин 4500, половину вернул Саша, вчера`.
    else parts[last - 1] += ` ${segment}`;
    isSettled = settled !== null || (isSettled && index > priced);
  }
  return parts;
}

/** `ужин 4500 и Саша вернул половину`, `обед 1800 половину вернули`: cut as if a comma stood there. */
function withoutShare(text: string): readonly string[] {
  const tokens = tokenize(text);
  let start = tokens.length;
  while (start > 0 && isOfShare(tokens[start - 1])) start -= 1;
  const [before, share] = [tokens.slice(0, start), tokens.slice(start)];
  const isTold = share.some(({ key }) => PART.test(key)) && share.some(({ key }) => SETTLED.test(key));
  if (!isTold || !hasNumber(before)) return [text];
  while (/^(?:[-.]|и|а|но)$/.test(before.at(-1)?.key ?? "")) before.pop();
  return [joinTokens(before), ", ", joinTokens(share)];
}

/** The words of `Саша вернул мне половину`. */
function isOfShare(token: Token | undefined): boolean {
  if (token === undefined) return false;
  const { key } = token;
  const isAbout = PART.test(key) || SETTLED.test(key) || TO_ME.has(key) || FILLERS.has(key);
  return isAbout || isPersonDoing(token) || isPersonTo(token);
}

/** The words about a part of the price that somebody gave back or will, without the part. Null for other words. */
function settledIn(before: string, text: string): string | null {
  if (/\d/.test(text)) return null;
  const tail = tokenize(text);
  const verb = tail.find(({ key }) => SETTLED.test(key) || KEPT.test(key));
  if (verb === undefined || tail.some(({ key }) => key === "не")) return null;
  const body = tokenize(before);
  if (!hasNumber(body) || hasWord(body, DEBTS)) return null;
  const isGiven = tail.some(isPersonTo);
  const byOther = tail.some(isPersonDoing) && !isGiven;
  const isNamed = byOther || isGiven || /ли$/.test(verb.key);
  // `аванс 40000, половину снял`.
  const isKept = KEPT.test(verb.key) && !isNamed && kindOf(body).type === "income";
  const isPart = tail.some(({ key }) => PART.test(key)) && (isNamed || isKept) && hasWords(body);
  // `кроссовки 5000, Петя вернул` may be the whole price, and what he only will return has not come yet.
  const isPast = /л[аио]?$/.test(verb.key);
  const isBought = body.some(({ key }) => (isPast ? isUsedUp(key) : isKnownThing(key))) && !hasWord(body, INCOME_NOUNS);
  if (!isPart && !(byOther && isBought)) return null;
  const words = tail.filter(({ key }, index) => !PART.test(key) && !(index === 0 && /^(?:но|а|и)$/.test(key)));
  return words.map((token) => token.text).join(" ");
}
