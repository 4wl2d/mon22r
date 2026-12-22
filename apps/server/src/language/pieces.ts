import { isQuestionAside, type Reading } from "../intents.js";
import { FARE, scanAmounts } from "./amounts.js";
import { cutApart } from "./apart.js";
import { cutByAccount, withParts } from "./by-account.js";
import { cutByDay } from "./by-day.js";
import { currencyCalled, currencyIn, currencyWord, hasCoins } from "./currencies.js";
import { monthOf, peelDay } from "./dates.js";
import { EXTRA } from "./differences.js";
import { type Surroundings, wholeAccount } from "./entries.js";
import { correctedLine } from "./fixes.js";
import { isPersonDoing, isPlaceForm } from "./forms.js";
import { isExactThing, isKnownThing, isUsedUp, thingsIn } from "./goods.js";
import {
  accountSaid,
  closingOf,
  currencyWithin,
  type Ending,
  endingOf,
  type Held,
  headingOf,
  hold,
  holdLead,
  isIdle,
  isPriced,
  isWrittenAmount,
  LONGEST_TITLE,
  leadOf,
  listOf,
  priceStandIn,
  saysTotal,
  shapeIn,
  type Titles,
} from "./headings.js";
import { kindOf } from "./kinds.js";
import { askedAfter, asksFirst, HOW_MUCH, readQuestion } from "./questions.js";
import { isAddress } from "./refusals.js";
import { readPleasantry, readRequest } from "./requests.js";
import { cutRunOn, ONE_MOVE, pricesIn } from "./runs.js";
import { type AccountHit, categoryOf, isAnyAccount, isCash, isOfAccount, isPaidWith, type Setting } from "./setting.js";
import { carryOver, interestOn, isMoved, loanIn, ONE_SUM, type Shape, timesApart } from "./shapes.js";
import {
  alsoExpected,
  alsoMonthly,
  beginsMonthly,
  changesLimit,
  closingRhythm,
  namesTwoDays,
  readBalance,
  readLimit,
  readSchedule,
} from "./standing.js";
import { readStatement } from "./statements.js";
import { findPhrase, joinTokens, type Token, tokenize } from "./tokens.js";
import { atLowerPrice, toldTwice } from "./told-twice.js";
import {
  addsUp,
  amountOfTotal,
  boughtAtDiscount,
  cutHead,
  cutTotal,
  GIVEN_AND_BACK,
  isChange,
  isHeadOf,
  namesChange,
  type Piece,
  withoutTotals,
} from "./totals.js";
import { readTransfer } from "./transfers.js";
import { GIVING_VERBS, INCOME_NOUNS, isSpendingVerb, PREPOSITIONS } from "./words.js";

const BULLET = /^(?:[•·*▪●◦‣☐☑✓✔>]|[-–—] |\d{1,2}[.)] )\s*/u;
/** `*450` corrects the message before when no other line begins so. */
const STARRED = /^\*[^\s*][^*]*$/u;
/** `*кофе 350*` is only stressed. */
const STRESSED = /^\*([^*]+)\*$/u;

/** A line of its own with `👍` or `🛒` says nothing about the others. */
const SAYS = /[\p{L}\p{N}\p{Sc}]/u;

/**
 * Cuts a message into entries: lines, then `;`, then `, `, ` и ` or plain spaces where every part has its amount.
 * What is said once, above some entries, before the first of them or after the last, goes with all of them.
 */
export function cutMessage(text: string, setting: Setting): readonly Piece[] {
  const typed = text.split("\n").flatMap((line) => cutNumbered(line.trim().replace(STRESSED, "$1")));
  const isBulleted = typed.filter((line) => STARRED.test(line)).length > 1;
  const entries = joinSplitEntries(
    typed
      .map((line) => (STARRED.test(line) && !isBulleted ? line : line.replace(BULLET, "")))
      .filter((line) => /[\p{L}\p{N}\p{Sc}\p{Extended_Pictographic}]/u.test(line)),
    setting,
  ).filter((line, _, all) => all.length === 1 || SAYS.test(line));
  const lines = joinDiscounted(entries, setting);
  const dated = lines.map((line, index) => withDayApart(line, lines.slice(index + 1), setting));
  const { rows, closing } = outlineOf(dated, setting);
  const pieces: Piece[] = [];
  let held: Held = { now: {}, above: {} };
  let owed: string | null = null;
  for (const { line, heading } of rows) {
    if (heading !== null) {
      held = hold(held, heading);
      continue;
    }
    const above = pieces.at(-1)?.source;
    const own = above === undefined ? line : withoutPlus(line, above);
    const interest = owed === null ? null : interestOn(own, shapeIn(own, setting), owed);
    const cut = cutLine(interest ?? own, held, setting);
    pieces.push(...cut.pieces);
    for (const { source } of cut.pieces) owed = loanIn(tokenize(source)) ?? owed;
    // `Транспорт` that lacks its price ends `Продукты` above it, and so does a word that nobody knows.
    const isGroup = !isPriced(line, setting) && isAnyTitle(tokenize(line), setting);
    held = isGroup ? hold(cut.held, { categoryId: undefined, categoryName: undefined }) : cut.held;
  }
  const leads = rows[0]?.line === pieces[0]?.source;
  return asBalances(withoutTotals(entriesIn(closed(pieces, closing)), leads, setting), setting);
}

function isAnyTitle(tokens: readonly Token[], setting: Setting): boolean {
  const [word, other] = tokens;
  const isUnknown = word?.kind === "word" && other === undefined && !isKnownThing(word.key);
  return isUnknown || categoryOf(tokens, setting) !== null;
}

/** A line of the message, with what it says about the others when it is a heading. */
type Row = { readonly line: string; readonly heading: Surroundings | null };
type Outline = { readonly rows: readonly Row[]; readonly closing: Omit<Ending, "list"> | null };

/** Tells the headings from the entries. A last line such as `всё вчера` or `картой` is about the lines above it. */
function outlineOf(lines: readonly string[], setting: Setting): Outline {
  const [last = "", ...above] = [...lines].reverse();
  if (above.length === 0) return { rows: lines.map((line) => ({ line, heading: null })), closing: null };
  const priced = lines.map((line) => isPriced(line, setting));
  /** The category and the month of the titles so far. */
  let titles: Titles = {};
  const rows = lines.map((line, index): Row => {
    if (priced[index] === true) return { line, heading: null };
    const end = priced.indexOf(false, index + 1);
    const heading = headingOf(line, lines.slice(index + 1, end === -1 ? undefined : end), setting, titles);
    const month = heading?.month ?? (heading?.day === undefined ? titles.month : undefined);
    const isAny = titles.isAny === true || heading !== null;
    titles = { categoryId: heading?.categoryId ?? titles.categoryId, month, isAny };
    return { line, heading };
  });
  // `кофе 3.50`, `булка 1.60`, `5.10`.
  if (isWrittenAmount(last, above, setting)) {
    return { rows: [...rows.slice(0, -1), { line: `= ${last}`, heading: null }], closing: null };
  }
  const closing = closingOf(last, setting);
  if (closing === null) return { rows, closing };
  const body = rows.slice(0, -1);
  const headings = body.flatMap((row) => (row.heading === null ? [] : [row]));
  // `обед 900`, `вчера`, `ужин 1200`, `сегодня`: the list begins with an entry, so every day closes its own group.
  const closes = ({ line, heading }: Row) =>
    !line.endsWith(":") && (heading?.day !== undefined) === (closing.said.day !== undefined);
  if (body[0]?.heading !== null || headings.length === 0 || closing.all || !headings.every(closes)) {
    return { rows: body, closing };
  }
  return { rows: turned([...body, { line: last, heading: closing.said }]), closing: null };
}

/** Puts every heading that closes its group in front of it. */
function turned(rows: readonly Row[]): readonly Row[] {
  const result: Row[] = [];
  let group: Row[] = [];
  for (const row of rows) {
    if (row.heading === null) {
      group.push(row);
      continue;
    }
    result.push(row, ...group);
    group = [];
  }
  return result;
}

function closed(pieces: readonly Piece[], closing: Outline["closing"]): readonly Piece[] {
  if (closing === null) return pieces;
  const { said, all } = closing;
  return pieces.map((piece) => ({
    ...piece,
    around: all ? { ...piece.around, ...said } : { ...said, ...piece.around },
  }));
}

/** `привет` above a list is not a purchase. */
function entriesIn(pieces: readonly Piece[]): readonly Piece[] {
  const spoken = pieces.filter((piece) => readPleasantry(tokenize(piece.source)) === null);
  return spoken.length > 0 ? spoken : pieces;
}

/** `карта 45000` may be a payment, but several accounts with nothing else said are what each of them holds. */
function asBalances(pieces: readonly Piece[], setting: Setting): readonly Piece[] {
  const priced = new Set(pieces.filter((piece) => isPriced(piece.source, setting)));
  if (priced.size < 2 || ![...priced].every((piece) => isAccountLine(piece.source, setting))) return pieces;
  // `350 евро, 200 евро` are two prices: one account holds one of them.
  const currencies = [...priced].flatMap(({ source }) => currencyOfSum(source, setting) ?? []);
  if (new Set(currencies).size < currencies.length) return pieces;
  // `счета` above them asks for nothing.
  const [first, ...others] = pieces;
  const listed = first === undefined || priced.has(first) ? pieces : others;
  return listed.map((piece) =>
    priced.has(piece) ? { ...piece, around: { ...piece.around, sets: "balance" } } : piece,
  );
}

/**
 * Nothing but an account and an amount, perhaps after a title: `на сегодня: карта 45000`. `картой 700` was paid, and
 * `на карту 700` was sent there.
 */
function isAccountLine(source: string, setting: Setting): boolean {
  const line = tokenize(source).filter(({ kind }) => kind !== "emoji");
  const colon = line.findIndex((token) => token.key === ":");
  const isTitle = colon > 0 && line[colon + 1]?.kind !== "number";
  const tokens = line.slice(isTitle ? colon + 1 : 0).filter((token) => !/^(?:[:=-]|на|в)$/.test(token.key));
  const [amount, other] = scanAmounts(tokens, setting.held);
  if (amount === undefined || other !== undefined) return false;
  const words = [...tokens.slice(0, amount.start), ...tokens.slice(amount.end)];
  if (words.length === 0) return amount.currency !== null;
  if (words.some((word) => isPaidWith(word, setting) || /^карт(?:очк)?у$/.test(word.key))) return false;
  return wholeAccount(words, setting) !== null || (setting.knowsAccounts && isAnyAccount(joinTokens(words)));
}

/** `350 евро`, when that is all the text says. */
function currencyOfSum(source: string, setting: Setting): string | null {
  const tokens = tokenize(source);
  const [amount] = scanAmounts(tokens, setting.held);
  return amount?.start === 0 && amount.end === tokens.length ? amount.currency : null;
}

/** `1. кофе 250 2. такси 700 3. обед 900`: numbers that count from one stand between entries. */
function cutNumbered(line: string): readonly string[] {
  const marks = [...line.matchAll(/(?<=^| )(\d{1,2})[.)] (?=\p{L})/gu)];
  const counts =
    marks.length > 1 && marks[0]?.index === 0 && marks.every((mark, index) => Number(mark[1]) === index + 1);
  return counts ? marks.map((mark, index) => line.slice(mark.index, marks[index + 1]?.index).trim()) : [line];
}

/** A name and its price on two lines are one entry: `кофе`, `350`, and `350`, `кофе` when every price comes first. */
function joinSplitEntries(lines: readonly string[], setting: Setting): readonly string[] {
  const isBare = (line: string) => {
    const shape = shapeIn(line, setting);
    return shape.amount !== null && !shape.named;
  };
  const isName = (line: string) => {
    const { amount, named, tokens } = shapeIn(line, setting);
    // `обед 900, такси 100` above `итого 1000` has its prices already.
    return amount === null && named && pricesIn(tokens, setting).length < 2 && !saysAbove(line, setting);
  };
  const start = lines.findIndex((line) => !saysAbove(line, setting));
  const pairs = lines.slice(Math.max(start, 0));
  // `хлеб`, `молоко`, `итого 240`: nothing but the total has a price, so it is one purchase.
  const names = pairs.filter(isName);
  const others = pairs.filter((line) => !names.includes(line));
  const total = names.length > 0 && others.length === 1 ? amountOfTotal(others[0] ?? "", setting) : null;
  if (total !== null) return [...lines.slice(0, lines.length - pairs.length), `${names.join(", ")} ${total}`];
  const pricesFirst =
    pairs.length > 1 &&
    pairs.length % 2 === 0 &&
    pairs.every((line, index) => (index % 2 === 0 ? isBare(line) : isName(line)));
  const joined: string[] = [];
  /** `обед` above `пн 650` and `вт 700` names all of them. */
  let name = "";
  for (const [index, line] of lines.entries()) {
    const previous = joined.at(-1);
    const isSecond = pricesFirst
      ? index > start && (index - start) % 2 === 1
      : isBare(line) && isName(lines[index - 1] ?? "");
    const isOfDay = !pricesFirst && isBare(line) && shapeIn(line, setting).dated;
    if (isSecond && previous !== undefined) {
      joined[joined.length - 1] = `${previous} ${line}`;
      name = isOfDay ? previous : "";
      continue;
    }
    if (!isOfDay) name = "";
    joined.push(name === "" ? line : `${name} ${line}`);
  }
  return joined;
}

/** `куртка 9000`, `скидка 900`, `итого 8100` are one purchase, as they are on one line, when no other stands above. */
function joinDiscounted(lines: readonly string[], setting: Setting): readonly string[] {
  const joined: string[] = [];
  let isFirst = true;
  let next = 0;
  for (const [index, line] of lines.entries()) {
    if (index < next) continue;
    const total: number = isFirst ? lines.findIndex((other, place) => place > index && !isChange(other, setting)) : -1;
    const bought: string | null =
      total === -1 ? null : boughtAtDiscount(lines.slice(index, total + 1).join(", "), setting);
    joined.push(bought ?? line);
    isFirst = bought !== null || pricesIn(shapeIn(line, setting).undated, setting).length === 0;
    if (bought !== null) next = total + 1;
  }
  return joined;
}

/** Whether a line is a heading whatever follows it. */
function saysAbove(line: string, setting: Setting): boolean {
  const heading = headingOf(line, [], setting);
  return heading !== null && Object.values(heading).some((value) => value !== undefined);
}

/** The pieces of some text and what holds after it. */
type Cut = { readonly pieces: readonly Piece[]; readonly held: Held };

const DASHED_LIST = /^(?:\p{L}[^,;\d]*-\d+(?:[.,]\d+)?(?:, ?| |$)){2,}$/u;

function cutLine(typed: string, given: Held, usual: Setting): Cut {
  const opened = openingCurrency(typed, usual);
  const list = opened?.list ?? typed;
  // A day in the same line does not end it: `сегодня в евро: такси 7, обед 20`.
  const said = opened === null ? {} : { currency: opened.currency };
  const held = { now: { ...given.now, ...said }, above: { ...given.above, ...said } };
  const { currency } = held.now;
  const setting = currency === undefined ? usual : { ...usual, bareCurrency: currency };
  // `кофе-350, такси-900`: one such word may be a name, a whole list of them is prices.
  const priced = DASHED_LIST.test(list) ? list.replace(/(?<=\p{L})-(?=\d)/gu, " ") : list;
  const line = withAccountTitles(priced, setting);
  const tokens = tokenize(line);
  const corrected = correctedLine(tokens, setting);
  if (corrected !== null && corrected !== "earlier") {
    // `кофе 350, точнее 450, булка 120` is a list still.
    const cut = cutLine(joinTokens(corrected), given, usual);
    if (cut.pieces.length > 1) return cut;
  }
  // `не 350, а 450` is one correction.
  const isWhole =
    isAddress(tokens) || readStatement({ tokens, tag: null, around: held.now }, setting) !== null || corrected !== null;
  if (isWhole) return { pieces: [{ source: line, around: held.now }], held: given };
  const clauses = line
    .replace(LIMIT_SENTENCE, "$1; ")
    .split(";")
    .flatMap((clause) => cutApart(clause.trim(), setting))
    .filter((clause) => clause !== "");
  const pieces: Piece[] = [];
  let inner = held;
  for (const clause of clauses) {
    const cut = cutClause(clause, inner, setting);
    pieces.push(...cut.pieces);
    inner = cut.held;
  }
  // After a dash it is only about this line: `карта - хлеб 120`.
  const lead = leadOf(priced, setting);
  if (!lead.colon) return { pieces, held: given };
  // `вчера: бар 3400` stands over the lines below too. Its category does not: they may be about anything.
  const { day, month, account, accountName, refused, sets, income } = lead.said;
  // So does `доходы 125000:` with nothing after it.
  const total = line.endsWith(":") ? { income } : {};
  return { pieces, held: hold(given, onlySaid({ day, month, account, accountName, refused, sets, ...total })) };
}

/** `10.11 евро: такси 7, музей 15` begins with a day, and `22.10 евро: такси 7, музей 15.10` with its total. */
function withDayApart(line: string, below: readonly string[], setting: Setting): string {
  const [, written = "", name = "", list = ""] = /^(\d{1,2}\.\d{1,2}) ([^\s\d:]+): ?(.*)$/u.exec(line) ?? [];
  const code = currencyCalled(tokenize(name)[0], setting.held);
  if (code === null || peelDay([...tokenize(written), priceStandIn], setting.today).said === null) return line;
  const inside = { ...setting, bareCurrency: code };
  const end = below.findIndex((other) => other.endsWith(":") || !isPriced(other, inside));
  const own = list === "" ? below.slice(0, end === -1 ? undefined : end) : listIn(list, inside)?.parts.map(textOf);
  return addsUp(`${written} ${name}`, own ?? [], inside) ? line : `${written} (${name}): ${list}`.trim();
}

/**
 * `в евро: кофе 3, такси 7`, `11 ноября в долларах: обед 20`, `лиры: кебаб 300, такси 500`, `в евро - обед 20`, `в лирах
 * обед 200`: the currency of the whole line. Without a colon only a day may stand before it, and a purchase follows.
 */
function openingCurrency(line: string, setting: Setting): { readonly list: string; readonly currency: string } | null {
  const tokens = tokenize(line);
  const isColon = (token: Token, index: number) =>
    token.key === ":" || (token.key === "-" && token.spaced && tokens[index + 1]?.kind === "word");
  const colon = tokens.slice(0, LONGEST_TITLE).findIndex(isColon);
  // `10.11 евро:` begins with a day.
  const head = [...tokens.slice(0, colon === -1 ? LONGEST_TITLE : colon), priceStandIn];
  const rest = peelDay(head, setting.today).rest.filter((token) => token !== priceStandIn);
  if (colon === -1) {
    // `всё в евро обед 12, такси 7`.
    const start = /^(?:все|это)$/.test(rest[0]?.key ?? "") ? 1 : 0;
    const found = currencyIn(rest, start, setting.held);
    if (found === null || !isExactThing(rest[found.end]?.key ?? "")) return null;
    return { list: joinTokens(leaving(tokens, rest.slice(0, found.end))), currency: found.code };
  }
  const isPriced = tokens[colon + 1]?.kind === "number";
  const words = rest.filter((token) => token.kind === "word");
  const found = currencyWithin(rest, words, setting);
  if (found === null) return null;
  // `отпуск в евро: отель 120` keeps its title, and nothing but a day needs no colon.
  const isTitle = !isPriced && found.said.length < rest.length;
  const list = joinTokens(leaving(tokens, isTitle ? found.said : [...found.said, ...tokens.slice(colon, colon + 1)]));
  return list === "" ? null : { list, currency: found.code };
}

/** `добавь 5000 к лимиту на кафе. такси 700`. */
const LIMIT_SENTENCE = /^([^.;]*(?:лимит|бюджет)[^.;]*[^\d.;])\. /iu;

/** What may be an account before a colon or a dash, and the word after it. */
const ACCOUNT_TITLE = /(?<=^|[,;.] )(на )?([^\s,;.:]+(?: [^\s,;.:]+)?)(?: [-–—]|:) (?=(\p{L}+))/giu;

/**
 * `карта - хлеб 120` and `на карте: хлеб 120` in the form that `карта: хлеб 120` has. `карта - наличные 5000` is a
 * move, and `на карте: рубли 300` is there.
 */
function withAccountTitles(line: string, setting: Setting): string {
  return line.replace(ACCOUNT_TITLE, (found, lead: string | undefined, name: string, next: string) => {
    const [words, [thing]] = [tokenize(name), tokenize(next)];
    const isPlace = lead === undefined || (isPlaceForm(words[0]?.key ?? "") && isKnownThing(thing?.key ?? ""));
    const isMeant = isPlace && thing !== undefined && currencyWord(thing) === null && !isOfAccount(thing, setting);
    return isMeant && categoryOf(words, setting) === null && accountSaid(words, setting) !== null ? `${name}: ` : found;
  });
}

function leaving(tokens: readonly Token[], taken: readonly Token[]): readonly Token[] {
  return tokens.filter((token) => !taken.some((other) => other.index === token.index));
}

/** Every question makes the rest of the line be read anew. */
const MOST_QUESTIONS = 4;

function cutClause(typed: string, held: Held, setting: Setting, questions = 0): Cut {
  const text = withParts(typed, setting);
  const asked = questions < MOST_QUESTIONS ? cutQuestion(text, setting) : null;
  if (asked !== null) {
    const cut = cutClause(asked.entry, held, setting, questions + 1);
    const question: Piece = { source: asked.question, around: {}, asks: true };
    return { ...cut, pieces: asked.isFirst ? [question, ...cut.pieces] : [...cut.pieces, question] };
  }
  if (asksFirst(tokenize(text)) && isRequest(text, setting)) {
    return { pieces: [{ source: text, around: {}, asks: true }], held };
  }
  const days = cutByDay(text, setting);
  const shares = days === null ? cutByAccount(text, setting) : { parts: days, said: {} };
  const listed =
    shares === null ? listIn(text, setting) : { parts: shares.parts.map(plainPart), said: shares.said, all: false };
  if (listed !== null) return share(listed, held, setting);
  const lead = leadOf(text, setting);
  const next = holdLead(held, lead, setting);
  // A day or a verb of its own takes the entry out from under `завтра` and `надо купить`.
  const own = lead.said.day !== undefined || "refused" in lead.said ? { refused: next.now.refused } : {};
  const { month, categoryName } = lead.said;
  return {
    pieces: [{ source: text, around: { ...held.now, ...onlySaid({ month, categoryName }), ...own } }],
    held: next,
  };
}

/** Without the things that are not said, so that they do not hide what is said elsewhere. */
function onlySaid(around: Surroundings): Surroundings {
  return Object.fromEntries(Object.entries(around).filter(([, value]) => value !== undefined));
}

/** `если потратить 5000, сколько останется` and `из 5000 потратил 3000, сколько осталось` tell about no payment. */
const SUPPOSED = /(?:^|\s)(?:если|бы|хочу|могу|можно)\s|^(?:из|от|до|с|со)\s\d/iu;
/** `на еду 30000` may be a plan, while `на бензин ушло 2000` was paid. */
const LED = /^(?:на|из|от|до|с|со)\s/iu;

type Asked = { readonly entry: string; readonly question: string; readonly isFirst: boolean };

/** `кофе 350, сколько осталось на кафе`: the entry is written and the question answered. */
function cutQuestion(text: string, setting: Setting): Asked | null {
  // `в 2026 сколько потратил` holds no entry.
  const isSaid = (token: Token) =>
    isSpendingVerb(token.key) || !(PREPOSITIONS.has(token.key) || isIdle(token, setting));
  const isEntry = (part: string) => {
    if (!isPriced(part, setting) || SUPPOSED.test(part) || / это$/i.test(part)) return false;
    const { said } = shapeIn(part, setting);
    return said.some(isSaid) && !(LED.test(part) && !said.some((token) => isSpendingVerb(token.key)));
  };
  const isEntries = (part: string) => isEntry(part) || listIn(part, setting) !== null;
  // `на бензин 2000, сколько осталось`.
  const isPaidFor = (part: string, question: string) =>
    /^на /iu.test(part) &&
    !SUPPOSED.test(part) &&
    /(?:^| )сколько осталось/iu.test(question) &&
    isPriced(part, setting);
  const tokens = tokenize(text);
  const place = askedAfter(tokens);
  if (place !== null && place.end > 0) {
    const [entry = "", question = ""] = [tokens.slice(0, place.end), tokens.slice(place.start)].map(joinTokens);
    // `кафе 5000, это лимит` sets it.
    const isLimit = /^(?:это )?(?:лимит|бюджет)$/iu.test(question) && nameIsCategory(entry, setting);
    const isTold = isEntries(entry) || (tokens[place.end]?.kind === "mark" && isPaidFor(entry, question));
    if ((place.isSure || isRequest(question, setting)) && isTold && !isLimit)
      return { entry, question, isFirst: false };
  }
  // `на что ушли деньги? кофе 350`, `какой остаток, кофе 350`, while `сколько вышло: кофе 350, обед 900` adds them up.
  const isMarked = text.includes("? ");
  const end = isMarked ? text.indexOf("? ") + 1 : asksFirst(tokens) ? text.search(/[,.!] /) : 0;
  const [question, entry] = [text.slice(0, Math.max(end, 0)), text.slice(end + 1).trim()];
  if (end < 1 || (!isMarked && isPriced(question, setting))) return null;
  // `сколько стоит евро, кофе 350`.
  const isSure =
    tokenize(question).filter(({ kind }) => kind === "word").length > 1 && HOW_MUCH.test(firstKey(question));
  return (isSure || isRequest(question, setting)) && isEntries(entry) ? { entry, question, isFirst: true } : null;
}

const firstKey = (text: string) => tokenize(text)[0]?.key ?? "";

function nameIsCategory(entry: string, setting: Setting): boolean {
  const tokens = tokenize(entry);
  const [amount] = scanAmounts(tokens, setting.held);
  return categoryOf(tokens.slice(0, amount?.start), setting) !== null;
}

/** A question or a command that shows something. */
function isRequest(text: string, setting: Setting): boolean {
  const line = { tokens: tokenize(text), tag: null, around: {} };
  const request = readRequest(line, setting);
  const reading = request ?? readQuestion(line, setting);
  return reading !== null && isQuestionAside(reading);
}

/** One entry of a line. `said` is what was said for it and is not in its text. */
type Part = { readonly text: string; readonly said: Surroundings };

/** The entries of one line, with what its end says about all of them. */
type Listed = Omit<Ending, "list"> & { readonly parts: readonly Part[] };

const plainPart = (text: string): Part => ({ text, said: {} });
/** A total inside a total is not looked for. */
const MOST_TOTALS = 2;

/** Null for a text that is one entry. */
function listIn(text: string, setting: Setting, depth = 0): Listed | null {
  const ending = endingOf(text, setting);
  const body = ending?.list ?? text;
  const listed = (depth < MOST_TOTALS ? cutTotals(body, depth, setting) : null) ?? cutList(body, setting);
  // `ужин на троих 4500, моя доля 1500` is one entry in other words.
  if (listed.parts.length < 2 && listed.parts[0]?.text === body) return null;
  return { parts: listed.parts, said: { ...ending?.said, ...listed.said }, all: listed.all || ending?.all === true };
}

/** `лидл 720: хлеб 90, молоко 150`, `хлеб 90, молоко 150 итого 240`: the total becomes a piece of its own. */
function cutTotals(text: string, depth: number, setting: Setting): Listed | null {
  const discounted = boughtAtDiscount(text, setting);
  if (discounted !== null) return { parts: [plainPart(discounted)], said: {}, all: false };
  const head = cutHead(text, setting);
  const under = head === null ? null : listIn(head.list, setting, depth + 1);
  if (head !== null && under !== null && isHeadOf(head, under.parts.map(textOf), setting)) {
    return { ...under, parts: [plainPart(head.total), ...under.parts] };
  }
  const end = cutTotal(text, setting);
  const above = end === null ? null : listIn(end.list, setting, depth + 1);
  if (end === null) return null;
  // `телефон 45000, скидка 5000, итого 40000` is one purchase.
  const bought = above?.parts.filter((part) => !isChange(part.text, setting)) ?? [];
  if (above !== null && bought.length > 1) return { ...above, parts: [...above.parts, plainPart(end.total)] };
  const tokens = tokenize(end.list);
  return namesChange(tokens) || scanAmounts(tokens, setting.held).length > 1
    ? { parts: [plainPart(text)], said: {}, all: false }
    : null;
}

const textOf = (part: { readonly text: string }) => part.text;

/** Walks through the entries of a line: what one of them begins with holds for the next ones too. */
function share({ parts, said, all }: Listed, held: Held, setting: Setting): Cut {
  const sets = setsOf(parts.map(textOf), setting);
  const head = tokenize(parts[0]?.text ?? "");
  const rhythm = {
    ...(beginsMonthly(head) ? { monthly: true } : {}),
    ...closingRhythm(tokenize(parts.at(-1)?.text ?? ""), setting.today),
  };
  // `вернули за куртку 3000 и за билеты 5000`.
  const isRefund = /^(?:мне )?(?:вернули|возврат) [^,]*?за /iu.test(parts[0]?.text ?? "");
  const isLimitHead = parts.length > 1 && changesLimit(head, setting);
  let inner = hold(held, said);
  let led = false;
  const pieces = parts.map((part, index): Piece => {
    const lead = leadOf(part.text, setting);
    inner = holdLead(
      inner,
      index === 0 && sets !== undefined ? { ...lead, said: { ...lead.said, sets } } : lead,
      setting,
    );
    led ||= lead.led;
    const expected = alsoExpected(head, tokenize(part.text), setting);
    // `добавь 5000 к лимиту на кафе, 2000 на такси` was not spent on taxis, and in `подними лимит на кафе до 25000, на
    // такси до 10000` the second one is a limit too.
    const isLimit = isLimitHead && index > 0 && /^(?:\d\S* )?на /iu.test(part.text);
    const isSecond = isLimit && / до \d/.test(part.text);
    const cash = index > 0 ? spentCash(parts[index - 1]?.text ?? "", part.text, setting) : null;
    const own = {
      ...(led ? { led } : {}),
      ...(cash === null ? {} : { account: cash }),
      ...(expected === undefined ? {} : { expected }),
      ...(index > 0 && alsoMonthly(head, tokenize(part.text), setting) ? { monthly: true } : {}),
      ...(isSecond ? ({ sets: "limit" } as const) : isLimit ? ({ refused: "not_understood" } as const) : {}),
      ...(isRefund && index > 0 && /^за /iu.test(part.text) ? ({ income: "refund" } as const) : {}),
    };
    return { source: part.text, around: { ...inner.now, ...part.said, ...(all ? said : {}), ...rhythm, ...own } };
  });
  return { pieces, held: inner };
}

/** The cash that `потратил 3000 на рынке` came from right after `снял 10000`. Null when it was not told so. */
function spentCash(before: string, text: string, setting: Setting): AccountHit | null {
  if (!tokenize(text).some(({ key }) => /^(?:по|ис|рас)тратил[аи]?$/.test(key))) return null;
  const taken = shapeIn(before, setting);
  const isTold = taken.said.some(({ key }) => /^снял[аи]?$/.test(key)) && shapeIn(text, setting).size <= taken.size;
  const move = isTold ? readTransfer({ tokens: taken.tokens, tag: null, around: {} }, setting) : null;
  const cash = setting.accounts.filter((own) => move?.type === "transfer" && own.item.id === move.destinationId);
  return cash.length > 0 && cash.every(isCash) ? { accounts: cash.map(({ item }) => item), others: [], end: 0 } : null;
}

/** `лимит на еду 30000, кафе 10000` and `на карте 12000, наличных 5000`: the first entry says what the others are. */
function setsOf(parts: readonly string[], setting: Setting): Surroundings["sets"] {
  const tokens = tokenize(parts[0] ?? "");
  const first = { tokens, tag: null, around: {} };
  const named = listOf(tokens[0]);
  if (named !== undefined) return named;
  // `добавь 5000 к лимиту на кафе, такси 700`: a change is about one limit.
  if (readLimit(first, setting)?.type === "limit") return changesLimit(tokens, setting) ? undefined : "limit";
  const holds = parts.slice(1).every((source) => isAccountLine(source, setting));
  return holds && readBalance(first, setting)?.type === "balance" ? "balance" : undefined;
}

const FEE = / (?:и |плюс |\+ |с )?(?=комисси[яией]{1,2} \d)/giu;
const PRICED = String.raw`(?<=\d ?(?:руб(?:л[а-я]+)?|р|дин(?:ар[а-я]*)?|евро|долл[а-я]*|eur|rsd|usd)?\.?)`;
/**
 * `, `, `. ` after a price, ` и `, ` | `, and ` + `, ` / `, ` плюс ` before a word. A plus after a price needs no
 * spaces: `кофе 250+обед 900`. A discount stands apart as it does after a comma: `обед 1200 скидка 200`.
 */
const SEPARATOR = new RegExp(
  String.raw`, |,(?=\p{L})|${PRICED}[.!] (?!по \d)(?=\p{L}|\d{1,2}(?:\.\d{2})? \p{L})| и | \| | а (?!не )(?=\p{L})| (?:\+|\/+|плюс) (?=\p{L})(?!мес)|${PRICED} ?\+ ?(?=\p{L})|${PRICED} (?:[-–—] )?(?=(?:скидк|сдач)[аиу] \d)`,
  "giu",
);

/** `ужин 4500, из них мои 1500` tells the share as `мои 1500` does. */
const OF_THEM = /из (?:них|которых) (?=(?:\d[\d ]* )?(?:мо[яеёи]|моих|моего|с меня)(?:$|[ ,]))/giu;
/** `обед 1200, минус 200` is the same as `обед 1200 минус 200`, while `минус 500 такси, минус 200 кофе` is a list. */
const TAKEN_OFF = /^((?:(?!минус ).)*\d[^,]{0,12}), (?=минус (?:скидк[аиу] )?\d[\d ]*(?:$|,|скидк))/iu;
/** `обед 1200 (скидка 200)`. */
const CHANGE_ASIDE = / \(((?:скидк|сдач)[аиу] [^()]*)\)/giu;

function cutList(typed: string, setting: Setting): Listed {
  const line = typed.replace(OF_THEM, "").replace(TAKEN_OFF, "$1 ").replace(CHANGE_ASIDE, ", $1");
  const whole: Listed = { parts: [plainPart(line)], said: {}, all: false };
  // `зарплата каждый месяц 10 и 25` and `аванс 20 числа, зарплата 5` name days, not prices.
  if (/ и |аванс/i.test(line) && namesTwoDays(tokenize(line))) return whole;
  if (ONE_MOVE.test(line)) {
    const end = [...line.matchAll(SEPARATOR)].find(
      ({ index }) => scanAmounts(tokenize(line.slice(0, index)), setting.held).length > 1,
    );
    const rest = end === undefined ? "" : line.slice(end.index + end[0].length);
    const others = listIn(rest, setting, MOST_TOTALS)?.parts ?? [plainPart(rest)];
    if (!others.every(({ text }) => ONE_MOVE.test(text) || shapeIn(text, setting).amount !== null)) return whole;
    return { ...whole, parts: [plainPart(line.slice(0, end?.index)), ...others] };
  }
  const clauses = withoutRestated(cutByPrices(line, setting), setting);
  const [last, ...others] = [...clauses].reverse();
  // `хлеб 90, молоко 150, 240`: the last amount only adds up the others.
  const repeats =
    last !== undefined &&
    !last.shape.named &&
    others.every((clause) => clause.shape.named) &&
    addsUp(last.text, others.map(textOf), setting);
  const parts = repeats ? clauses.slice(0, -1) : clauses;
  const isUnpriced = parts.every(({ shape }) => shape.amount === null);
  const written = parts.map(textOf);
  const shapes = parts.map(({ shape }) => shape);
  const texts = isUnpriced ? written : carryOver(written, shapes);
  if (texts === null) return whole;
  return {
    parts: texts.flatMap((text, index) =>
      cutFee(index === 0 ? text : withoutPlus(text, texts[index - 1] ?? ""), setting)
        .flatMap((share) => cutByDay(share, setting) ?? [share])
        .map((share) => ({ text: share, said: parts[index]?.said ?? {} })),
    ),
    said: sharedEnd(clauses, setting),
    all: false,
  };
}

/** `фигма 15 евро, списали 1760 динаров, такси 700` is two purchases, and the first of them is said twice. */
function withoutRestated(clauses: readonly Clause[], setting: Setting): readonly Clause[] {
  const left: Clause[] = [];
  for (const [index, clause] of clauses.entries()) {
    const previous = left.at(-1);
    const reduced = withReduced(left, clause, setting);
    if (reduced !== null) {
      left.splice(-2, 2, reduced);
      continue;
    }
    // `обед 12 евро и 1400 динар` was paid in both.
    // `кофе по 200, чай по 150, итого 900, такси 700`: the total is of both.
    const isTotal = left.length > 1 && clause.shape.tokens.some(saysTotal);
    const isApart = previous === undefined || isTotal || (clause.joint === " и " && clause.shape.said.length === 0);
    // `молоко 120, хлеб 180, со скидкой 250` may be about both of them.
    const isOfAll = left.length > 1 && index === clauses.length - 1;
    const lower = isApart || isOfAll ? null : atLowerPrice(previous.shape, clause.shape);
    const text = isApart ? null : (lower ?? toldTwice(previous.shape, clause.shape, setting));
    if (previous === undefined || text === null) left.push(clause);
    else left[left.length - 1] = { ...previous, text, shape: shapeIn(text, setting) };
  }
  return left;
}

/** `куртка 12000, скидка 3000, заплатил 9000`, `джинсы 5000, скидка 1000, 4000`: what was paid in the end. */
function withReduced(left: readonly Clause[], { text, shape }: Clause, setting: Setting): Clause | null {
  const [change, bought] = [...left].reverse();
  if (change === undefined || bought === undefined || !isChange(change.text, setting)) return null;
  const isPaid = shape.amount !== null && shape.said.every((token) => isSpendingVerb(token.key));
  if (!isPaid || shape.size >= bought.shape.size || isChange(text, setting)) return null;
  const whole = `${joined([bought, change])} = ${joinTokens(shape.paid)}`;
  return { ...bought, text: whole, shape: shapeIn(whole, setting) };
}

/**
 * Paid on top of the entry before it, not received: `кофе 350, +50 чаевые`, and `+ доставка 150` below `пицца 900`.
 * `+5000 от мамы`, `+ мама 5000` and `+халтура 5000` still came in.
 */
function withoutPlus(text: string, before: string): string {
  const [sign, ...words] = tokenize(text);
  const [next] = words;
  if (!/^(?:\+|плюс)$/.test(sign?.key ?? "") || next === undefined) return text;
  const thing = words.find((word) => word.kind === "word" && currencyWord(word) === null);
  const isListed = next === thing && (next.spaced ? !isPersonDoing(next) : isKnownThing(next.key));
  const isExtra = words.some((word) => EXTRA.test(word.key)) || findPhrase(words, ["на", "чай"]) !== -1;
  const isPaid = isListed || isExtra || isUsedUp(thing?.key ?? "");
  return isPaid && kindOf(tokenize(before)).type !== "income" ? text.replace(/^(?:\+|плюс) ?/i, "") : text;
}

/** `обед 900 и ужин 1200 вчера`: both were yesterday, unless the other one says its own day. */
function sharedEnd(clauses: readonly Clause[], setting: Setting): Surroundings {
  const [last, ...others] = [...clauses].reverse();
  if (last !== undefined && giveTogether(last, others)) return { income: "income" };
  if (last?.joint !== " и ") return {};
  const endOf = ({ text, shape }: Clause) => {
    const index = shape.paid.at(-1)?.index;
    return (index === undefined ? null : closingOf(textAfter(text, index), setting))?.said ?? {};
  };
  const end = endOf(last);
  const own = others.map((clause) => ({ ...leadOf(clause.text, setting).said, ...endOf(clause) }));
  const isFree = (sort: "day" | "account") => own.every((said) => said[sort] === undefined);
  const isUnpaid = others.every((clause) => clause.shape.payer.length === 0);
  return isFree("day") && isFree("account") && isUnpaid ? end : {};
}

/** `Петя 1500, Маша 1500 скинули`: the verb at the end is about both of them. */
function giveTogether({ shape }: Clause, others: readonly Clause[]): boolean {
  const [person, verb] = shape.said;
  const isAfter = verb !== undefined && verb.index > (shape.paid.at(-1)?.index ?? verb.index);
  if (!isAfter || !verb.key.endsWith("ли") || !GIVING_VERBS.has(verb.key) || !isPersonDoing(person)) return false;
  return others.length > 0 && others.every(({ shape: { said } }) => said.length === 1 && isPersonDoing(said[0]));
}

/** What stands after the token with this index. */
function textAfter(text: string, index: number): string {
  return joinTokens(tokenize(text).filter((token) => token.index > index));
}

/** `перевёл маме 5000 с комиссией 50`: the bank's share is a payment of its own, unless it is the total. */
function cutFee(text: string, setting: Setting): readonly string[] {
  const place = [...text.matchAll(FEE)].at(-1);
  if (place === undefined) return [text];
  const [paid, fee] = [text.slice(0, place.index), text.slice(place.index + place[0].length)];
  const [whole, share] = [shapeIn(paid, setting), shapeIn(fee, setting)];
  if (whole.amount === null || share.amount === null || share.size * 2 > whole.size) return [text];
  return [paid, fee.replace(/^\S+/, "комиссия")];
}

/** A part of a line between two separators, with the one before it. */
type Clause = Part & { readonly joint: string; readonly shape: Shape };

/** Cuts at the separators. A part without a price belongs to the next one: `пицца, кола 900, такси 500` is two. */
function cutByPrices(text: string, setting: Setting): readonly Clause[] {
  const inside = [...text.matchAll(/\([^()]*\)?/g)].map(
    (match) => [match.index, match.index + match[0].length] as const,
  );
  const marks = [...text.matchAll(SEPARATOR)].filter(
    ({ index }) => !inside.some(([from, to]) => index > from && index < to) && !joinsDays(text, index),
  );
  if (marks.length === 0) return runIn(text, "", setting);
  const clauses = ["", ...marks.map((mark) => mark[0])].flatMap((joint, index) => {
    const before = marks[index - 1];
    const start = before === undefined ? 0 : before.index + before[0].length;
    return runIn(text.slice(start, marks[index]?.index), joint, setting);
  });
  const parts: Clause[] = [];
  let waiting: readonly Clause[] = [];
  for (const [index, clause] of clauses.entries()) {
    // `снял наличные, кофе 350`: the first part lacks its own amount.
    if (waiting.length > 0 && swallows(waiting, clause, [...waiting, clause], setting)) {
      parts.push(...unpriced(waiting, setting));
      waiting = [];
    }
    const above = waiting.length === 0 ? parts.at(-1) : undefined;
    const counted = above === undefined ? null : withCount(above, clause, setting);
    if (counted !== null) {
      parts[parts.length - 1] = counted;
      continue;
    }
    // `джинсы 5000, скидка 1000`: the bot says that it is not spent. `дал 500, сдача 300` tells one thing.
    if (waiting.length === 0 && clause.shape.amount === null && isChange(clause.text, setting)) {
      const both = above === undefined ? "" : joined([above, clause]);
      if (above === undefined || !(isChange(both, setting) || GIVEN_AND_BACK.test(both))) parts.push(clause);
      else parts[parts.length - 1] = { ...above, text: both };
      continue;
    }
    waiting = [...waiting, clause];
    if (!isPrice(clause.shape, clauses, setting)) continue;
    const previous = parts.at(-1);
    if (previous !== undefined && completes(clause.shape, previous.shape)) {
      parts[parts.length - 1] = { ...previous, text: joined([previous, ...waiting]) };
      waiting = [];
      continue;
    }
    if (isRoute(clause.shape, clauses[index + 1]?.shape)) continue;
    // The words before the comma count too: `кофе, 350` is named.
    const part = joined(waiting);
    const named = clause.shape.named || (waiting.length > 1 && shapeIn(part, setting).named);
    const joint = waiting[0]?.joint ?? "";
    parts.push({ ...clause, text: part, joint, shape: { ...clause.shape, named } });
    waiting = [];
  }
  const last = parts.at(-1);
  if (last !== undefined && waiting.length > 0 && swallows(waiting, last, [last, ...waiting], setting)) {
    return [...parts, ...unpriced(waiting, setting)];
  }
  // `кофе, снял наличные`: both lack their amounts, and each is asked about.
  if (last === undefined || (last.shape.amount === null && waiting.length > 0)) {
    return [...parts, ...unpriced(waiting, setting)];
  }
  if (parts.length === 1) return [{ ...plainPart(text), joint: "", shape: shapeIn(text, setting) }];
  // Whatever follows the last amount stays with it.
  return [...parts.slice(0, -1), { ...last, text: joined([last, ...waiting]) }];
}

/** `помидоры по 220, взяла 2 кг, такси 500`: the second part says how many there were at the price of one. */
function withCount(priced: Clause, clause: Clause, setting: Setting): Clause | null {
  if (clause.shape.amount !== null || !/ по \d|\d ?(?:за |\/)\p{L}/u.test(priced.text)) return null;
  const text = joined([priced, clause]);
  const shape = shapeIn(text, setting);
  return shape.size === priced.shape.size ? null : { ...priced, text, shape };
}

/** `билеты на 5 и 6 ноября 3000`: the first number is a day too. */
function joinsDays(text: string, index: number): boolean {
  const word = /^ и \d{1,2} (\p{L}+)/u.exec(text.slice(index, index + 20))?.[1]?.toLowerCase();
  return (
    word !== undefined && monthOf(word) !== null && /(?:^| )\d{1,2}$/.test(text.slice(Math.max(0, index - 3), index))
  );
}

/**
 * Whether a move or a plan without an amount would take the price of a purchase beside it: `кофе 350, снял наличные`,
 * `зп 120000, перевёл на вклад`. In `наличные 5000, положил на карту` both parts tell about the same money.
 */
function swallows(
  waiting: readonly Clause[],
  { text, shape }: Clause,
  all: readonly Clause[],
  setting: Setting,
): boolean {
  // `вчера, с карты, снял наличные` is as long as a move gets.
  if (waiting.length > 3) return false;
  const keys = shape.said.map((token) => token.key);
  const isBought = thingsIn(keys).length > 0;
  if (!isBought && !keys.some((key) => INCOME_NOUNS.has(key))) return false;
  const words = joined(waiting);
  if (lacksAmount(readTransfer(lineOf(words), setting))) {
    return (
      readTransfer(lineOf(text), setting) === null && readTransfer(lineOf(joined(all)), setting)?.type === "transfer"
    );
  }
  return isBought && isPlanAlone(words, setting);
}

const lineOf = (text: string) => ({ tokens: tokenize(text), tag: null, around: {} });
const lacksAmount = (reading: Reading | null) => reading?.type === "unclear" && reading.reason === "no_amount";

function isPlanAlone(words: string, setting: Setting): boolean {
  return /^(?:жд[уе]м?|план) /i.test(words) && lacksAmount(readSchedule(lineOf(words), setting));
}

/** Clauses that all lack an amount. `кофе, снял наличные` is a purchase and a move, `хлеб, молоко` one purchase. */
function unpriced(clauses: readonly Clause[], setting: Setting): readonly Clause[] {
  const groups: { readonly clauses: Clause[]; sort: "bought" | "moved" | null }[] = [];
  for (const clause of clauses.length > MOST_WAITING ? [] : clauses) {
    const sort = sortOf(clause, setting);
    const group = groups.at(-1);
    if (group === undefined || (sort !== null && group.sort !== null && (sort !== group.sort || sort === "moved"))) {
      groups.push({ clauses: [clause], sort });
      continue;
    }
    group.clauses.push(clause);
    group.sort ??= sort;
  }
  const isMixed = groups.some(({ sort }) => sort === "bought") && groups.some(({ sort }) => sort === "moved");
  return (isMixed ? groups.map((group) => group.clauses) : [clauses]).map((group): Clause => {
    const text = joined(group);
    return { ...plainPart(text), joint: group[0]?.joint ?? "", shape: shapeIn(text, setting) };
  });
}
/** More clauses than this are a story and not a list. */
const MOST_WAITING = 10;

function sortOf({ text, shape }: Clause, setting: Setting): "bought" | "moved" | null {
  if (lacksAmount(readTransfer(lineOf(text), setting)) || isPlanAlone(text, setting)) return "moved";
  const keys = shape.said.map((token) => token.key);
  return thingsIn(keys).length > 0 || keys.some((key) => INCOME_NOUNS.has(key)) ? "bought" : null;
}

function joined(clauses: readonly Clause[]): string {
  return clauses
    .map((clause, index) => (index === 0 ? clause.text : clause.joint + clause.text))
    .join("")
    .trim();
}

/** `хлеб за 90 молоко за 150` between two commas is two purchases, as it is without any. */
function runIn(text: string, joint: string, setting: Setting): readonly Clause[] {
  // `такси 700, продукты 500 налом 700 картой`.
  const days = cutByDay(text, setting);
  const run = days !== null ? { parts: days, said: {} } : (cutRunOn(text, setting) ?? cutByAccount(text, setting));
  if (run === null || (days === null && isMoveOrDraft(text, setting)))
    return [{ ...plainPart(text), joint, shape: shapeIn(text, setting) }];
  return run.parts.map((source, index) => {
    // `хлеб 90 молоко 150 + сыр 480`: the plus joins two purchases.
    const part = index === 0 ? source : source.replace(/^\+ ?(?=\p{L})/u, "");
    return { text: part, said: run.said, joint: index === 0 ? joint : " ", shape: shapeIn(part, setting) };
  });
}

/**
 * `перевод 100 eur евро карта 11700` is one move with two amounts, and so is one that lacks something. `карта 45000
 * наличные 12000` is not: both hold the same currency, so as much would have arrived as was sent.
 */
function isMoveOrDraft(text: string, setting: Setting): boolean {
  const reading = readTransfer({ tokens: tokenize(text), tag: null, around: {} }, setting);
  // `зп 120000 отложил 20000`: two sums of the same money are no single move.
  if (reading?.type === "unclear" && reading.reason === "bad_amount") return false;
  if (reading?.type !== "transfer" || reading.arrival === undefined) return reading !== null;
  const [source, destination] = [reading.sourceId, reading.destinationId].map(
    (id) => setting.accounts.find(({ item }) => item.id === id)?.item.currency,
  );
  return source !== destination;
}

/**
 * Whether a part has a price of its own. `2 кофе, 3 булки 900` counts things and `iphone 15 и чехол 90000` starts
 * with a model, so none of them is a list.
 */
function isPrice(shape: Shape, clauses: readonly Clause[], setting: Setting): boolean {
  if (shape.amount === null || shape.aside) return false;
  const shapes = clauses.map((clause) => clause.shape).filter((other) => other.amount !== null);
  const counts = shape.counts && !shapes.every((other) => other.counts);
  if (counts && (!hasCoins(setting.bareCurrency) || !shapes.every((other) => other.amount?.start === 0))) return false;
  const times = hasCoins(setting.bareCurrency) ? 100 : 20;
  return !shape.modelLike || shape.size * times > Math.max(...shapes.map((other) => other.size));
}

/** `автобус 25, 90`, `автобус 25, билет 90`: the price follows the number of the bus. */
function isRoute({ amount }: Shape, next: Shape | undefined): boolean {
  if (amount?.weak !== true || next === undefined || next.amount === null) return false;
  return !next.named || FARE.test(next.said[0]?.key ?? "");
}

/** `перевёл 500 евро на карту, пришло 58600`: the second part ends the first. */
function completes(shape: Shape, previous: Shape | undefined): boolean {
  if (previous === undefined || !shape.arrives) return false;
  // `фигма 15 евро, вышло 1760` is a price in other money.
  const isPriceOf = shape.said.every((token) => saysTotal(token)) && !previous.tokens.some(isMoved);
  if (isPriceOf && shape.said.length > 0 && timesApart(previous, shape) < ONE_SUM) return false;
  return previous.sends || previous.amount?.currency !== shape.amount?.currency;
}
